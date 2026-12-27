import json, subprocess, sys
from playwright.sync_api import sync_playwright
srv=subprocess.Popen(["node","test/server.mjs"],stdout=subprocess.PIPE); srv.stdout.readline()
WALLET="""window.__sent=[];window.__ap=false;window.ethereum={on(){},request:async({method,params})=>{
 if(method==='eth_requestAccounts'||method==='eth_accounts')return ['0x1111111111111111111111111111111111111111'];
 if(method==='eth_chainId')return window.__chain||'0x1';if(method==='wallet_switchEthereumChain'){const e=new Error('x');e.code=4902;throw e}
 if(method==='wallet_addEthereumChain'){window.__chain=params[0].chainId;return null}
 if(method==='eth_sendTransaction'){if(window.__reject){const e=new Error('no');e.code=4001;throw e}window.__sent.push(params[0]);return '0x'+'ab'.repeat(32)}throw new Error(method)}}"""
try:
 with sync_playwright() as p:
  b=p.chromium.launch(); errs=[]
  def page(w,h,loc):
   c=b.new_context(viewport={"width":w,"height":h},locale=loc); c.add_init_script(WALLET); g=c.new_page()
   g.on("pageerror",lambda e:errs.append(str(e))); g.on("console",lambda m:errs.append(m.text) if m.type=="error" and "503" not in m.text else None)
   def rt(r):
    x=g.request.post("http://localhost:8123/mock",data=json.dumps({"url":r.request.url,"body":r.request.post_data})); r.fulfill(status=200,headers={"access-control-allow-origin":"*","access-control-allow-headers":"*"},body=x.text())
   g.route("https://rpc.testnet.qms.finance/**",rt); g.route("https://testnet.qmsscan.io/**",rt); g.goto("http://localhost:8123/"); return g
  def ask(g,x): g.fill("#cmd",x); g.press("#cmd","Enter")
  def idle(g): g.wait_for_selector("#go:not([disabled])",timeout=20000)
  g=page(1240,900,"en-US"); g.screenshot(path="/tmp/q1.png")
  g.click("#connect"); g.wait_for_selector("#bal dl"); g.wait_for_timeout(400)
  g.click("#examples button:nth-child(2)"); g.wait_for_selector("#plan .verdict"); idle(g); g.wait_for_timeout(500); g.screenshot(path="/tmp/q2.png")
  print("STEPS",g.inner_text(".steps")); assert "2.5 QMS" in g.inner_text("#plan"); assert g.is_disabled(".primary")
  g.check(".ack input"); g.evaluate("window.__reject=true"); g.click(".primary"); g.wait_for_selector("#notice:not([hidden])"); print("REJECT",g.inner_text("#notice")); g.evaluate("window.__reject=false")
  g.click(".primary"); g.locator(".status",has_text="Final.").wait_for(timeout=15000); s=g.evaluate("window.__sent"); assert len(s)==1 and int(s[0]["value"],16)==25*10**17
  idle(g); ask(g,"Why is that high risk?"); g.locator(".msg.bot",has_text="Context:").wait_for(); print(g.locator(".msg.bot").last.inner_text()); idle(g)
  ask(g,"Compare the risk of USDC and USDT"); g.locator(".msg.bot",has_text="same risk").wait_for(); idle(g); assert g.locator("#plan").count()==1
  ask(g,"hi"); g.locator(".msg.bot",has_text="<img").wait_for(); assert g.locator("#thread img").count()==0; idle(g)
  ask(g,"swap 2 USDC to QMS"); g.wait_for_timeout(300); idle(g); g.wait_for_selector("#plan .ack input"); g.check(".ack input"); g.click(".primary"); g.locator(".status",has_text="Final.").wait_for(timeout=20000); s=g.evaluate("window.__sent"); print([x["data"][:10] for x in s]); assert int(s[1]["data"][-64:],16)==2000000
  idle(g); g.request.get("http://localhost:8123/down/503"); ask(g,"what now"); g.wait_for_selector("#notice:not([hidden])"); print("DOWN",g.inner_text("#notice")); g.wait_for_timeout(300); g.request.get("http://localhost:8123/down/"); g.screenshot(path="/tmp/q3.png")
  g.click("#new"); assert g.is_visible("#hero")
  m=page(375,800,"en-US"); m.screenshot(path="/tmp/q4.png"); m.click("#examples button:nth-child(3)"); m.locator(".msg.bot",has_text="same risk").wait_for(); ask(m,"check 0xDd4D61DF875cc613E1372c78827a5F4C2741bf11"); m.wait_for_selector("#plan .verdict"); m.wait_for_timeout(700); m.screenshot(path="/tmp/q5.png")
  print("overflow",m.evaluate("document.documentElement.scrollWidth"),"errors",errs); b.close(); assert not errs
finally: srv.kill()
