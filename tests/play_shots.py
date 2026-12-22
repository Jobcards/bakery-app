# Makes the Microsoft Store screenshots (1366x768) with made-up demo data.
import asyncio, subprocess, sys, time, os
from playwright.async_api import async_playwright
HERE=os.path.dirname(os.path.abspath(__file__)); ROOT=os.path.dirname(HERE); OUT=os.path.join(ROOT,"store","phone")
URL="http://localhost:8793/index.html?relay=ws://localhost:7447"
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path="/usr/bin/google-chrome",args=["--no-sandbox"])
    async def pg(w=1366,h=768):
        c=await b.new_context(viewport={"width":w,"height":h},device_scale_factor=(8/3 if w<500 else 1)); x=await c.new_page(); await x.goto(URL); return x
    d=await pg(); await d.fill("#l_user","Admin"); await d.fill("#l_pass","demo-developer-2026"); await d.click("#loginBtn"); await d.wait_for_selector("#addCo",timeout=30000)
    await d.click("#addCo"); await d.fill("#c_name","Demo Bakery Services"); await d.fill("#c_details","1 Main Road, Durban 4001\nTel 031 000 0000\nVAT no. 4000000000"); await d.fill("#c_adminName","Office Admin"); await d.fill("#c_adminUser","demoadmin"); await d.fill("#c_adminPass","demo-pass-1")
    await d.check("#c_quo"); await d.check("#c_inv"); await d.click("#coSave"); await d.wait_for_selector(".member:has-text('Demo Bakery')",timeout=30000)
    a=await pg(405,720); await a.fill("#l_user","demoadmin"); await a.fill("#l_pass","demo-pass-1"); await a.click("#loginBtn"); await a.wait_for_selector("#fab",timeout=40000)
    jobs=[("Seaside Supermarket","Rack oven","Oven not reaching temperature","Cleaned flame sensor, replaced igniter, tested OK"),
          ("Hilltop Bakery","Dough mixer","Mixer tripping on start","Replaced contactor and overload, tested under load"),
          ("Riverside Deli","Fridge","Fridge warm","Cleaned condenser, regassed, holding 3 degrees")]
    for cust,eq,fault,work in jobs:
        await a.click("#fab"); await a.wait_for_selector("#f_customer"); await a.fill("#f_customer",cust); await a.fill("#f_site","Durban"); await a.fill("#f_equipment",eq); await a.fill("#f_fault",fault); await a.fill("#f_work",work)
        await a.fill("#f_timeIn","08:00"); await a.fill("#f_timeOut","10:15"); await a.fill("#f_signName","Store Manager")
        await a.click("#saveBottom"); await a.wait_for_selector("#pdfOne",timeout=20000); await a.click("[data-go=list]")
    await a.wait_for_timeout(4500); await a.screenshot(path=os.path.join(OUT,"1-job-cards.png"))
    await a.click(".card >> nth=0"); await a.wait_for_selector("#pdfOne"); await a.wait_for_timeout(4000); await a.screenshot(path=os.path.join(OUT,"2-job-card.png"))
    await a.click("[data-go=list]"); await a.click("#fab"); await a.wait_for_selector("#f_customer"); await a.fill("#f_customer","Seaside Supermarket"); await a.fill("#f_equipment","Deck oven"); await a.wait_for_timeout(500); await a.screenshot(path=os.path.join(OUT,"3-new-job-card.png"))
    await a.click("#cancelForm") if await a.locator("#cancelForm").count() else None
    for tab,name in [("#tabVan","4-inventory.png"),("#tabReports","5-reports.png")]:
        if await a.locator(tab).count():
            await a.click(tab); await a.wait_for_timeout(1200); await a.screenshot(path=os.path.join(OUT,name))
    await b.close()
relay=subprocess.Popen(["node",os.path.join(HERE,"relay.js"),"7447"],stdout=subprocess.DEVNULL)
web=subprocess.Popen([sys.executable,"-m","http.server","8793","-d",os.path.join(ROOT,"www")],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(1.2)
try: asyncio.run(main())
finally: relay.terminate(); web.terminate()
