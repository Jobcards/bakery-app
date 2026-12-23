# Test of the company server (server/server.js): pairing, only paired companies, syncing, copying in from public relays,
# backups and restore. Run from the repo root after `npm run build`:  python3 tests/test_server.py
import os, subprocess, time, json, tempfile, urllib.request, http.cookiejar, shutil, gzip
HERE=os.path.dirname(os.path.abspath(__file__)); ROOT=os.path.dirname(HERE)
results=[]
def ok(name,cond,extra=""): results.append(bool(cond)); print(("PASS " if cond else "FAIL ")+name+(f"  [{extra}]" if not cond and extra else ""))
def cli(*a): return json.loads(subprocess.run(["node",os.path.join(HERE,"server_client.mjs"),*a],capture_output=True,text=True,timeout=30).stdout.strip().splitlines()[-1])
FAKECF=os.path.join(tempfile.mkdtemp(),"cloudflared")
open(FAKECF,"w").write("#!/bin/sh\necho 'INF |  https://fake-link-test.trycloudflare.com  |' 1>&2\nexec sleep 3600\n"); os.chmod(FAKECF,0o755)
def start(data,port,mirror="",extra=None):
    env={**os.environ,"PORT":str(port),"DATA_DIR":data,"MIRROR_RELAYS":mirror,"JCS_UPDATES":"0",**(extra or {})}
    p=subprocess.Popen(["node",os.path.join(ROOT,"server","server.js")],env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
    for _ in range(50):
        try: urllib.request.urlopen(f"http://localhost:{port}/admin/api/status",timeout=1); return p
        except Exception: time.sleep(0.2)
    raise SystemExit("server didn't start")
def web(port):
    cj=http.cookiejar.CookieJar(); op=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    def call(path,body=None,raw=False):
        req=urllib.request.Request(f"http://localhost:{port}{path}",data=(body if isinstance(body,bytes) else json.dumps(body).encode()) if body is not None else None,method="POST" if body is not None else "GET")
        try: r=op.open(req,timeout=20); d=r.read(); return (200,d if raw else json.loads(d))
        except urllib.error.HTTPError as e: return (e.code,json.loads(e.read() or b"{}"))
    return call
d1=tempfile.mkdtemp(); d2=tempfile.mkdtemp()
pubrelay=subprocess.Popen(["node",os.path.join(HERE,"relay.js"),"7448"],stdout=subprocess.DEVNULL); time.sleep(0.6)
import hashlib
srv=start(d1,8790,"ws://localhost:7448",{"CLOUDFLARED":FAKECF}); W="ws://localhost:8790"
try:
    call=web(8790)
    ok("the server's page is the app",b"<html" in urllib.request.urlopen("http://localhost:8790/",timeout=5).read()[:300].lower())
    ok("server controls answer on its own PC",call("/admin/api/status")[1].get("server") is True)
    rq=urllib.request.Request("http://localhost:8790/admin/api/status",headers={"cf-connecting-ip":"1.2.3.4"})
    try: urllib.request.urlopen(rq,timeout=5); far=200
    except urllib.error.HTTPError as e: far=e.code
    ok("…but not through the internet link",far==403)
    st=call("/admin/api/status")[1]; code=st["code"]; ok("connection code shown (like K7P2-9XMQ)",len(code)==9 and code[4]=="-",code)
    time.sleep(4.5); st=call("/admin/api/status")[1]; ok("internet link started and shown",st["link"]["state"]=="on" and "trycloudflare" in st["link"]["url"],st["link"])
    f=cli("find","ws://localhost:7448"); h=hashlib.sha256(("mjc-srv|"+code.replace("-","")).encode()).hexdigest()[:32]
    ok("server posts where phones can find it, by its code",f and f[0]["c"]==h and f[0]["urls"][0]=="wss://fake-link-test.trycloudflare.com",f)
    A=cli("key"); B=cli("key")
    r=cli("put",W,A["sk"],"rec1"); ok("a company that isn't paired can't use the server",not r["ok"] and "blocked" in r.get("msg",""),r)
    ok("wrong pairing code refused",not cli("pair",W,A["sk"],"AAAA-BBBB")["ok"])
    # something company A sent through a public relay before the server existed
    ok("(public relay has an older record)",cli("put","ws://localhost:7448",A["sk"],"old-from-public")["ok"])
    r=cli("pair",W,A["sk"],code.lower(),"Zululand Service Providers"); ok("company A pairs with the code (any case)",r["ok"])
    time.sleep(1); f2=cli("find","ws://localhost:7448"); ok("after pairing, a new code is posted",f2[0]["c"]!=h)
    ok("the code only works once",not cli("pair",W,B["sk"],code)["ok"])
    ok("A's phones can sync through the server",cli("put",W,A["sk"],"rec1")["ok"])
    ok("big records (photo parts) go through",cli("put",W,A["sk"],"photo1","",str(90000))["ok"])
    g=cli("get",W,A["pk"]); ok("A's records come back from the server",{"rec1","photo1"}<=set(g["ds"]) and max(g["sizes"])>=90000,g)
    ok("company B (not paired) is still refused",not cli("put",W,B["sk"],"b1")["ok"] and cli("get",W,B["pk"])["n"]==0)
    time.sleep(2.5)
    ok("records A sent through the public relays are copied in","old-from-public" in cli("get",W,A["pk"])["ds"])
    ok("live: new records on the public relay are copied in",cli("put","ws://localhost:7448",A["sk"],"later-public")["ok"]); time.sleep(1.5)
    ok("…and arrive",("later-public" in cli("get",W,A["pk"])["ds"]))
    st=call("/admin/api/status")[1]; ok("company listed with its records",st["companies"][0]["name"]=="Zululand Service Providers" and st["companies"][0]["records"]>=4,st["companies"])
    code2=st["code"]; ok("company B pairs with a new code",cli("pair",W,B["sk"],code2,"Plumbing Co")["ok"] and cli("put",W,B["sk"],"b1")["ok"])
    ok("each company only gets its own records",cli("get",W,B["pk"])["ds"]==["b1"] and "b1" not in cli("get",W,A["pk"])["ds"])
    r=call("/admin/api/backup",{}); ok("back up now",r[0]==200 and r[1]["name"].endswith(".jobcards.gz"))
    st=call("/admin/api/status")[1]; ok("backup listed",len(st["backups"])==1 and st["lastBackup"]>0)
    usb=tempfile.mkdtemp(); gone=os.path.join(tempfile.mkdtemp(),"stick")
    ok("default schedule: every day at 02:00",st["bak"]["freq"]=="daily" and st["bak"]["hour"]==2)
    r=call("/admin/api/backupcfg",{"freq":"12h","hour":3,"keep":5,"copies":[{"path":usb,"label":"USB stick"}]}); ok("backup schedule and a copy place saved",r[0]==200 and r[1]["bak"]["freq"]=="12h" and r[1]["bak"]["keep"]==5,r)
    ok("the latest backup is copied to the new place straight away",len([x for x in os.listdir(os.path.join(usb,"Workforce backups")) if x.endswith(".jobcards.gz")])==1)
    ok("a place that can't be used is refused",call("/admin/api/backupcfg",{"copies":[{"path":usb},{"path":"/no/such/drive"}]})[0]==400)
    ok("places on this PC are listed",isinstance(call("/admin/api/backupplaces")[1].get("places"),list))
    time.sleep(61); call("/admin/api/backup",{}); fs_=[x for x in os.listdir(os.path.join(usb,"Workforce backups")) if x.endswith(".jobcards.gz")]
    st=call("/admin/api/status")[1]; ok("each new backup is copied there too",len(fs_)==2 and st["bakStatus"][usb]["ok"] is True,fs_)
    code_,raw=call("/admin/backups/"+st["backups"][0]["name"],raw=True); lines=gzip.decompress(raw).decode().splitlines()
    ok("backup downloads, with every record",code_==200 and len(lines)-1==st["records"],f"{len(lines)-1} vs {st['records']}")
    ok("backup file is encrypted data only (no readable job cards)",all('"content"' in l for l in lines[1:]))
    call("/admin/api/company",{"pk":B["pk"],"active":False}); ok("switching a company off stops it",not cli("put",W,B["sk"],"b2")["ok"])
    # restore into a brand new server
    srv2=start(d2,8791,""); c2=web(8791)
    r=c2("/admin/api/restore",raw); ok("restore a backup into a new server",r[0]==200 and r[1]["restored"]==len(lines)-1,r)
    ok("restored server serves the company's records",{"rec1","photo1","old-from-public"}<=set(cli("get","ws://localhost:8791",A["pk"])["ds"]))
    ok("restored server knows the companies (A can keep syncing)",cli("put","ws://localhost:8791",A["sk"],"after-restore")["ok"])
    ok("not a backup file: refused",c2("/admin/api/restore",b"hello")[0]==400)
    srv2.terminate()
    # updates: the app part comes from the update channel by itself (a stand-in channel here)
    import http.server, threading, functools
    ch=tempfile.mkdtemp(); os.makedirs(os.path.join(ch,"web","lib"))
    open(os.path.join(ch,"web","index.html"),"w").write("<html><body>new app 999</body></html>"); open(os.path.join(ch,"web","lib","x.js"),"w").write("//x")
    open(os.path.join(ch,"update.json"),"w").write(json.dumps({"web":999,"version":"1.0.999","files":["index.html","lib/x.js"]}))
    hs=http.server.ThreadingHTTPServer(("127.0.0.1",8797),functools.partial(http.server.SimpleHTTPRequestHandler,directory=ch)); threading.Thread(target=hs.serve_forever,daemon=True).start()
    pub=tempfile.mkdtemp(); shutil.copytree(os.path.join(ROOT,"server","public"),pub,dirs_exist_ok=True)
    d3=tempfile.mkdtemp(); srv3=start(d3,8796,"",{"JCS_UPDATES":"1","JCS_UPDATE_URL":"http://127.0.0.1:8797/","PUBLIC_DIR":pub}); c3=web(8796)
    r=c3("/admin/api/update",{}); ok("server updates the app part by itself",r[0]==200 and r[1]["version"]=="1.0.999",r)
    ok("…and serves the new version",b"new app 999" in urllib.request.urlopen("http://localhost:8796/",timeout=5).read() and os.path.exists(os.path.join(pub,"lib","x.js")))
    srv3.terminate(); hs.shutdown()
    # restart keeps everything
    srv.terminate(); srv.wait(); srv=start(d1,8790,"")
    ok("after a restart the records are still there",{"rec1","photo1","later-public"}<=set(cli("get",W,A["pk"])["ds"]))
    ok("the app is served for use on the PC",b"<html" in urllib.request.urlopen("http://localhost:8790/app/",timeout=5).read()[:300].lower())
finally:
    srv.terminate(); pubrelay.terminate(); shutil.rmtree(d1,ignore_errors=True); shutil.rmtree(d2,ignore_errors=True)
print(f"{sum(results)}/{len(results)} passed"); raise SystemExit(0 if all(results) else 1)
