import base64, json, os, subprocess, sys, urllib.request, urllib.error

OWNER='yanfei0725'; REPO='dsh-qwen-paint'; ROOT='K:/ai/dsh-qwen-paint'
HDRS={'Authorization':'Bearer '+os.environ['GH_TOKEN'],'Accept':'application/vnd.github+json',
      'Content-Type':'application/json','User-Agent':'dsh-release'}
API=f'https://api.github.com/repos/{OWNER}/{REPO}'

def call(method,path,payload=None):
    data=None if payload is None else json.dumps(payload).encode()
    req=urllib.request.Request(API+path,data=data,method=method,headers=HDRS)
    try:
        with urllib.request.urlopen(req,timeout=120) as r:
            b=r.read().decode(); return json.loads(b) if b.strip() else {}
    except urllib.error.HTTPError as e:
        print('HTTP',e.code,method,path,e.read().decode()[:500]); sys.exit(1)

out=subprocess.run(['git','status','--porcelain','-z'],cwd=ROOT,capture_output=True).stdout.decode('utf-8','surrogateescape')
files=[]
for rec in out.split('\0'):
    if not rec: continue
    p=rec[3:]
    if p.startswith('"'):
        p=json.loads(p)
    files.append(p)
print('files=',len(files))

head=call('GET','/git/ref/heads/main')['object']['sha']
base=call('GET','/git/commits/'+head)['tree']['sha']
print('head',head)

items=[]
for p in files:
    full=os.path.join(ROOT,p)
    with open(full,'rb') as f: raw=f.read()
    want=subprocess.run(['git','hash-object',full],cwd=ROOT,capture_output=True,text=True).stdout.strip()
    blob=call('POST','/git/blobs',{'content':base64.b64encode(raw).decode(),'encoding':'base64'})
    got=blob['sha']
    if got!=want:
        print('MISMATCH',p,want,got); sys.exit(1)
    items.append({'path':p,'mode':'100644','type':'blob','sha':got})
    print('OK',p[:60])

tree=call('POST','/git/trees',{'base_tree':base,'tree':items})
msg='1.2.11: VLM 社区原版可选下载包 + 只读探测端点；修测试盲区'
c=call('POST','/git/commits',{'message':msg,'tree':tree['sha'],'parents':[head]})
call('PATCH','/git/refs/heads/main',{'sha':c['sha'],'force':False})
print('COMMIT',c['sha'])
