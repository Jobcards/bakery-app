# End-to-end test of phone-to-phone sync (no server): a local test relay, an admin phone and two technician phones.
# Run from the repo root after `npm run build`:  python3 tests/test_relay.py
import asyncio, subprocess, sys, time, os, json
from playwright.async_api import async_playwright
HERE=os.path.dirname(os.path.abspath(__file__)); ROOT=os.path.dirname(HERE); SHOTS=os.environ.get("SHOTS","")
URL="http://localhost:8793/index.html?relay=ws://localhost:7447"
errors=[]; results=[]
def ok(n,cond,extra=""):
    results.append(bool(cond)); print(("PASS" if cond else "FAIL"),n,extra)
async def shot(pg,name):
    if SHOTS: await pg.screenshot(path=os.path.join(SHOTS,name))
async def login(pg,u,p):
    await pg.wait_for_selector("#l_user"); await pg.fill("#l_user",u); await pg.fill("#l_pass",p); await pg.click("#loginBtn")
async def newcard(pg,cust,photo=True,parts=0,km=""):
    await pg.click("#tabList"); await pg.click("#fab"); await pg.fill("#f_customer",cust); await pg.fill("#f_site","Empangeni"); await pg.fill("#f_equipment","Rack oven"); await pg.fill("#f_serial","RM-4471"); await pg.fill("#f_work","Serviced")
    await pg.fill("#f_timeIn","08:00"); await pg.fill("#f_timeOut","10:30")
    if km: await pg.fill("#f_km",km)
    if parts:
        await pg.click("[data-tog='jobType:breakdown']"); await pg.click("[data-tog='dept:bakery']"); await pg.click("[data-tog='dept:deli']"); await pg.click("[data-tog='dept:maintenance']")
        await pg.fill("#f_custRef","PO 55120"); await pg.fill("#f_model","Rotomax 68"); await pg.fill("#f_fault","Oven not reaching temperature, burner cutting out after 10 minutes."); await pg.fill("#f_work","Cleaned flame sensor and replaced the door seal. Tested for 45 minutes at 220 C, holding temperature.")
        await pg.fill("#f_parts","1 Door seal 600mm"); await pg.fill("#f_partsNeeded","1 Steam solenoid valve\n2 Oven light globes")
        await pg.fill("#f_signName","Zanele Mthembu"); cv=pg.locator("#signPad"); await cv.scroll_into_view_if_needed(); bx=await cv.bounding_box()
        await pg.mouse.move(bx["x"]+30,bx["y"]+90); await pg.mouse.down()
        for i in range(1,40): await pg.mouse.move(bx["x"]+30+i*7,bx["y"]+90+(30 if i%2 else -30)*(1-i/60))
        await pg.mouse.up()
    if parts:
        await pg.click("#pickOpen"); await pg.wait_for_selector("#picker .part")
        for _ in range(parts): await pg.click("#picker .part:has-text('Element') button[data-d='1']")
        await shot(pg,"p1_picker.png"); await pg.click("#pickDone")
    if photo:
        await pg.set_input_files("#galIn",os.path.join(HERE,"photo.jpg")); await pg.wait_for_function("!document.querySelector('.ph .up')",timeout=15000)
    await pg.click("#saveBottom"); await pg.wait_for_selector("#pdfOne"); await pg.click("[data-go=list]")
async def addco(pg,name,details,aname,auser,apw,inv,cur="ZAR",quo=False,depts=(),own=None,machines=True):
    await pg.click("#addCo"); await pg.fill("#c_name",name); await pg.fill("#c_details",details); await pg.fill("#c_adminName",aname); await pg.fill("#c_adminUser",auser); await pg.fill("#c_adminPass",apw)
    if inv: await pg.check("#c_inv")
    if inv: await pg.check("#c_mac")
    if own:
        await pg.fill("#c_deptNew",own); await pg.click("#c_deptAdd")
    for d in depts: await pg.click(f"[data-codept='{d}']")
    if not machines: await pg.uncheck("#c_machines")
    await pg.select_option("#c_cur",cur)
    if quo: await pg.check("#c_quo")
    if inv: await pg.set_input_files("#c_logo",os.path.join(HERE,"biglogo.png")); await pg.wait_for_selector("#c_logoBox img",timeout=20000)
    await shot(pg,"c1_addcompany.png"); await pg.click("#coSave"); await pg.wait_for_selector(f".member:has-text('{name}')",timeout=30000)
async def synced(pg): await pg.wait_for_function("['Synced','Sincronizado'].includes(document.querySelector('#syncState').textContent)",timeout=30000)
async def cards(pg,n): await pg.wait_for_function(f"document.querySelectorAll('.card').length==={n}",timeout=40000)
async def page(b):
    ctx=await b.new_context(viewport={"width":400,"height":860},accept_downloads=True); pg=await ctx.new_page()
    pg.on("pageerror",lambda e:errors.append(str(e))); await pg.goto(URL); return ctx,pg
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path=os.environ.get("CHROME","/usr/bin/google-chrome"),args=["--no-sandbox"])
    dctx,dev=await page(b)
    await dev.wait_for_selector("#l_user"); ok("sign-in screen has no setup button or server box",await dev.locator("#l_server").count()==0 and await dev.locator("#goSetup").count()==0)
    await login(dev,"Admin","1234"); await dev.wait_for_selector("text=10 or more characters",timeout=20000); ok("short developer password refused",True)
    await login(dev,"Admin","macadams-dev-2026"); await dev.wait_for_selector("#addCo",timeout=20000); ok("developer login opens the Companies screen",await dev.eval_on_selector(".tabbar","e=>e.hidden"))
    await addco(dev,"Zululand Service Providers","12 Bullion Boulevard, Alton, Richards Bay 3900\nTel 035 555 0100\nservice@zsp.example\nVAT no. 4123456789","Fred Schallies","zspadmin","zsp-1234",True,quo=True,depts=("Bakery","Deli","Butchery","Maintenance"))
    await addco(dev,"Coastal Bakery Services","5 Harbour Road, Durban 4001\nTel 031 555 0200","Nomsa Zulu","cbsadmin","cbs-1234",False,cur="MZN",quo=True,depts=("Plumbing",),own="Solar",machines=False)
    ok("developer added two companies with their own admin logins",await dev.locator(".member").count()==2)
    ok("a large logo file is taken and shows on the companies list",await dev.locator(".member:has-text('Zululand') img.cothumb").count()==1); await dev.wait_for_timeout(2500); await shot(dev,"c2_companies.png")
    await dev.click("#settingsBtn"); await dev.click("#signOut"); await login(dev,"admin","macadams-dev-2026"); await dev.wait_for_function("document.querySelectorAll('.member').length===2",timeout=30000)
    ok("developer signs in again with the same password and sees the companies",True)
    await dev.evaluate("window.onUpdate({type:'apk',version:'1.0.99',url:'about:blank'})"); ok("app shows the new-version banner",await dev.locator("#updBar:not([hidden]) >> text=1.0.99").count()==1)
    await dev.evaluate("document.querySelector('#updBar').hidden=true")
    actx,admin=await page(b)
    await login(admin,"zspadmin","zsp-1234"); await admin.wait_for_selector("#tabTeam:not([hidden])",timeout=30000); await admin.wait_for_function("document.querySelector('#coName').textContent==='Zululand Service Providers'",timeout=20000)
    ok("company admin signs in and sees their own company name",True)
    ok("invoicing is on for this company (set by the developer)",await admin.eval_on_selector("#tabInv","e=>!e.hidden"))
    await admin.wait_for_function("!document.querySelector('#coBadge').hidden&&document.querySelector('#coLogo2').getAttribute('src').startsWith('data:')",timeout=30000); ok("the company's own logo shows next to the Macadams one",not await admin.eval_on_selector("#macBadge","e=>e.hidden") and await admin.eval_on_selector('#coLogo','e=>e.getAttribute("src")')=='macadams-logo.png')
    await admin.click("#tabTeam")
    for n,u,pw in [("Sipho Dlamini","sipho","oven-1234"),("Thabo Nkosi","thabo","mixer-4567")]:
        await admin.click("#addTech"); await admin.fill("#t_name",n); await admin.fill("#t_user",u); await admin.fill("#t_pass",pw); await admin.click("#teamSave"); await admin.wait_for_selector(f".member:has-text('{n}')",timeout=20000)
    ok("admin created two technician logins",await admin.locator(".member").count()==2); await synced(admin)

    sctx,sipho=await page(b)
    await login(sipho,"sipho","wrong-pass"); await sipho.wait_for_selector("text=Wrong username or password",timeout=20000); ok("wrong password refused",True)
    await login(sipho,"sipho","oven-1234"); await sipho.wait_for_selector("text=No job cards yet",timeout=30000); ok("Sipho signed in on his own phone with just username and password",await sipho.eval_on_selector("#tabTeam","e=>e.hidden"))
    await sipho.click("#tabVan"); await sipho.click("#addPart"); await sipho.fill("#p_partNo","EL-1"); await sipho.fill("#p_desc","Element"); await sipho.fill("#p_qty","5"); await sipho.fill("#p_price","450"); await sipho.click("#partForm button[type=submit]"); await sipho.wait_for_selector(".part:has-text('Element')")
    await newcard(sipho,"Bakery A",parts=2,km="40"); await newcard(sipho,"Bakery B",photo=False); await synced(sipho)
    nos=await sipho.eval_on_selector_all(".card .jn","e=>e.map(x=>x.textContent)"); ok("running job numbers from Sipho's own block",sorted(nos)==["010001","010002"],str(nos))
    await sipho.click(".card:has-text('Bakery A')"); await sipho.wait_for_selector("text=Breakdown"); ok("job type and department show on the job card",await sipho.locator("text=Bakery, Deli, Maintenance").count()==1)
    async with sipho.expect_download() as dl: await sipho.click("#pdfOne")
    d=await dl.value
    if SHOTS: await d.save_as(os.path.join(SHOTS,"job.pdf"))
    ok("technician gets Send PDF and Print on the job card",await sipho.locator("#printOne").is_visible() and "Send PDF" in await sipho.inner_text("#pdfOne"))
    # the test browser can't really print, so catch the print call on the hidden frame
    await sipho.evaluate("""()=>{const ce=document.createElement.bind(document);document.createElement=(t,...a)=>{const e=ce(t,...a);if(String(t).toLowerCase()==='iframe'){Object.defineProperty(e,'contentWindow',{get(){return {focus(){},print(){window.__printed=(window.__printed||0)+1}}}})}return e}}""")
    await sipho.click("#printOne"); await sipho.wait_for_function("window.__printed===1",timeout=20000); ok("Print builds the job card and opens printing",await sipho.locator("iframe[src^='blob:']").count()==1)
    await sipho.wait_for_function("document.querySelector('#printOne').textContent.includes('Print')",timeout=20000)
    await sipho.click("[data-go=list]")
    await sipho.click("#tabVan"); await sipho.wait_for_timeout(300); ok("picked parts came off the van stock (5 - 2 = 3)",await sipho.inner_text(".part:has-text('Element') .qty output")=="3"); await sipho.click("#tabList")
    await sipho.click(".card:has-text('Bakery A')"); await sipho.click("#editOne"); await sipho.click("#pickOpen"); await sipho.click("#picker .part:has-text('Element') button[data-d='-1']"); await sipho.click("#pickDone"); await sipho.click("#saveTop"); await sipho.wait_for_selector("#pdfOne"); await sipho.click("[data-go=list]")
    await sipho.click("#tabVan"); await sipho.wait_for_timeout(300); ok("taking one back off the job card returns it to the van (4)",await sipho.inner_text(".part:has-text('Element') .qty output")=="4"); await sipho.click("#tabList"); await synced(sipho)
    await admin.click("#tabList"); await cards(admin,2); ok("Sipho's job cards reached the admin's phone",True)
    await admin.wait_for_selector(".thumbs-mini img[src]",timeout=30000); ok("the photo came across too",True); await shot(admin,"r2_admin.png")
    await admin.click("#tabCust"); await admin.wait_for_selector(".card.cust:has-text('Bakery A')"); ok("customer and machine profile reached the admin",True)
    # invoicing
    await admin.click("#settingsBtn"); await admin.fill("#v_labourRate","650"); await admin.fill("[data-lrate='bakery']","700");
    ok("a labour rate for each of the company's departments",await admin.locator("[data-lrate]").count()==4); await admin.fill("#v_kmRate","8.5"); await admin.fill("#v_callout","350"); await admin.fill("#v_vatNo","4123456789"); await admin.fill("#v_bank","FNB, Zululand Service Providers\nAccount 62 000 000 000, branch 250655"); await shot(admin,"i0_settings.png"); await admin.click("#setForm button[type=submit]")
    await admin.click("#tabInv"); ok("tab is called Billing when quotes and invoices are both on",await admin.inner_text("#tabInvLbl")=="Billing")
    await admin.click("[data-billtab=inv]"); await admin.wait_for_selector("[data-newinv]"); ok("completed job cards show as ready to invoice",await admin.locator("[data-newinv]").count()==2)
    await admin.click(".mach:has-text('Bakery A') [data-newinv]"); await admin.wait_for_selector("#invLines .line"); await admin.wait_for_timeout(300); await shot(admin,"i1_form.png")
    tot=await admin.inner_text("#invTot .grand b"); ok("invoice drafted from the job card at the Bakery labour rate: call-out 350 + 2.5 h x 700 + 40 km x 8.50 + 1 x 450 = 2 890.00, plus 15% VAT = 3 323.50",tot=="R 3 323.50",tot)
    descs=await admin.eval_on_selector_all("#invLines input[data-il$=':desc']","e=>e.map(x=>x.value)"); ok("labour line names the department",any(x.startswith("Labour, Bakery") for x in descs),str(descs))
    await admin.click("#invSave"); await admin.wait_for_selector("#invPdf"); await shot(admin,"i2_invoice.png"); ok("invoice saved with the first number",await admin.locator("text=INV-0001").count()>0)
    async with admin.expect_download() as dl: await admin.click("#invPdf")
    d=await dl.value
    if SHOTS: await d.save_as(os.path.join(SHOTS,"invoice.pdf"))
    ok("invoice PDF made",os.path.getsize(await d.path())>15000,d.suggested_filename)
    await admin.click("#invPaid"); await admin.wait_for_selector(".jobhead .pill:has-text('Paid')"); ok("invoice marked paid",True)
    # quote from a job card, then turned into an invoice
    await admin.click("#tabList"); await admin.click(".card:has-text('Bakery A')"); await admin.click("[data-newquo]"); await admin.wait_for_selector("#invLines .line")
    descs=await admin.eval_on_selector_all("#invLines input[data-il$=':desc']","e=>e.map(x=>x.value)"); ok("quote picks up the parts needed from the job card","Steam solenoid valve" in descs and "Oven light globes" in descs,str(descs))
    ok("quote has a valid-until date",await admin.input_value("#i_validUntil")!="")
    i=descs.index("Steam solenoid valve"); await admin.fill(f"input[data-il='{i}:price']","1200")
    await admin.click("#invSave"); await admin.wait_for_selector("#quoPdf"); await shot(admin,"q1_quote.png"); ok("quote saved as QUO-0001",await admin.locator("text=QUO-0001").count()>0)
    async with admin.expect_download() as dl: await admin.click("#quoPdf")
    d=await dl.value
    if SHOTS: await d.save_as(os.path.join(SHOTS,"quote.pdf"))
    ok("quote PDF made",d.suggested_filename=="QUO-0001.pdf")
    await admin.click("#quoAccept"); await admin.wait_for_selector(".jobhead .pill:has-text('Accepted')"); await admin.click("#quoToInv"); await admin.wait_for_selector("#invLines .line")
    await admin.click("#invSave"); await admin.wait_for_selector("#invPdf"); ok("accepted quote turned into invoice INV-0002",await admin.locator("text=INV-0002").count()>0)
    await admin.click("[data-go=inv]"); await admin.click("[data-billtab=quo]"); await admin.click("[data-quo]"); await admin.wait_for_selector("text=Invoice INV-0002"); ok("the quote links to its invoice",True)
    await admin.click("[data-go=inv]"); await admin.click("[data-billtab=inv]"); await admin.wait_for_timeout(2700); await shot(admin,"i3_list.png"); ok("the invoiced job cards left the ready list",await admin.locator("[data-newinv]").count()==1)
    await sipho.wait_for_timeout(1500); ok("technicians don't get the Invoices tab",await sipho.eval_on_selector("#tabInv","e=>e.hidden"))
    # a second company sees nothing of the first
    cctx,cbs=await page(b); await login(cbs,"cbsadmin","cbs-1234"); await cbs.wait_for_selector("#tabTeam:not([hidden])",timeout=30000); await cbs.wait_for_function("document.querySelector('#coName').textContent==='Coastal Bakery Services'",timeout=20000); await synced(cbs); await cbs.wait_for_timeout(1500)
    ok("the other company's admin sees none of the first company's job cards",await cbs.locator(".card").count()==0)
    await cbs.click("#tabCust"); await cbs.wait_for_timeout(500); ok("nor its customers",await cbs.locator(".card.cust").count()==0)
    ok("company with quotes only gets a Quotes tab",await cbs.inner_text("#tabInvLbl")=="Quotes" and not await cbs.eval_on_selector("#tabInv","e=>e.hidden"))
    m=await cbs.evaluate("money(1234.5)"); ok("its amounts are in meticais",m=="1.234,50 MT",m)
    await cbs.click("#tabList"); await cbs.click("#fab"); await cbs.wait_for_selector("#f_customer")
    lk=await cbs.evaluate("appLinkText(S.company)"); ok("its app link is the Job Cards version",lk.endswith("") and "JobCards.apk" in lk and "BakeryJobCards" not in lk,lk[:80])
    ok("company admin can share the app link",await cbs.evaluate("accountSection().includes('shareApp')"))
    ok("company without machines: no machine, model or serial on its job card",await cbs.eval_on_selector("#f_equipment","e=>e.closest('.section').hidden"))
    chips=await cbs.eval_on_selector_all("[data-tog^='dept:']","e=>e.map(x=>x.textContent)"); ok("its own departments, including one it added (Solar)",chips==["Plumbing","Solar"],str(chips))
    await cbs.click("[data-tog='dept:Solar']"); await cbs.fill("#f_customer","Harbour Flats"); await cbs.fill("#f_work","Replaced geyser valve"); await cbs.click("#saveBottom"); await cbs.wait_for_selector("#pdfOne")
    ok("department shows on the saved job card",await cbs.locator("dd:has-text('Solar')").count()==1)
    async with cbs.expect_download() as dl: await cbs.click("#pdfOne")
    d=await dl.value
    if SHOTS: await d.save_as(os.path.join(SHOTS,"job_nomachine.pdf"))
    ok("the company set without the Macadams logo doesn't show it",await cbs.eval_on_selector("#macBadge","e=>e.hidden")); await cctx.close()

    tctx,thabo=await page(b); await login(thabo,"thabo","mixer-4567"); await thabo.wait_for_selector("#fab",timeout=30000); await synced(thabo); await thabo.wait_for_timeout(1500)
    ok("Thabo's phone doesn't show Sipho's job cards",await thabo.locator(".card").count()==0)
    await thabo.click("#tabCust"); await thabo.wait_for_selector(".card.cust:has-text('Bakery A')",timeout=20000); ok("Thabo does get the shared customer list",True)
    await tctx.set_offline(True); await newcard(thabo,"Bakery C (no signal)",photo=False)
    ok("Thabo's numbers come from his own block, so offline cards never clash",await thabo.eval_on_selector(".card .jn","e=>e.textContent")=="020001")
    await thabo.wait_for_function("document.querySelector('#syncState').textContent.startsWith('Offline')",timeout=40000); ok("offline: saved on the phone and waiting",True,await thabo.inner_text("#syncState"))
    await tctx.set_offline(False); await thabo.click("#settingsBtn"); await thabo.click("#syncBtn"); await synced(thabo); await thabo.click("[data-go=list]")
    await admin.click("#tabList"); await cards(admin,3); ok("back online: the card reached the admin",True)
    # admin edits a technician's card; the technician's phone gets the change
    await admin.click(".card:has-text('Bakery B')"); await admin.click("#editOne"); await admin.fill("#f_notes","Checked by admin"); await admin.click("#saveTop"); await admin.wait_for_selector("#pdfOne"); await synced(admin)
    await sipho.click(".card:has-text('Bakery B')"); await sipho.wait_for_selector("text=Checked by admin",timeout=30000); ok("admin's edit reached the technician's phone",True); await sipho.click("[data-go=list]")
    await admin.click("[data-go=list]"); await admin.click("#tabVan"); await admin.wait_for_selector("#vanTechSel"); ok("admin can open each technician's van",len(await admin.eval_on_selector_all("#vanTechSel option","o=>o.map(x=>x.textContent)"))==3)
    # admin adds a part, puts it on Sipho's van, and sets the mark-up
    await admin.click("#addPart"); await admin.fill("#p_partNo","SV-9"); await admin.fill("#p_desc","Steam valve"); await admin.fill("#p_qty","0")
    ok("admin's part form lists the technicians' vans",await admin.locator("[data-asg]").count()==2)
    await admin.fill(".part:has-text('Sipho') [data-asgq]","3"); ok("typing a quantity ticks that van",await admin.is_checked(".part:has-text('Sipho') [data-asg]"))
    await admin.click("[data-ptab=markup]"); ok("mark-up tab",await admin.locator("#p_cost").is_visible() and not await admin.locator("#p_partNo").is_visible())
    await admin.fill("#p_cost","200"); await admin.fill("#p_mk","30"); ok("cost 200 + 30% mark-up = 260.00",await admin.input_value("#p_price")=="260.00",await admin.input_value("#p_price"))
    await admin.fill("#p_price","300"); ok("selling price 300 on cost 200 = 50% mark-up",await admin.input_value("#p_mk")=="50")
    await admin.fill("#p_mk","30"); await shot(admin,"v1_markup.png"); await admin.click("#partForm button[type=submit]"); await admin.wait_for_selector("text=Part saved on 2 vans",timeout=10000); await synced(admin)
    ok("admin sees the price and mark-up on the van list",await admin.locator(".part:has-text('Steam valve'):has-text('30% mark-up')").count()==1)
    await sipho.click("#tabVan"); await sipho.wait_for_selector(".part:has-text('Steam valve')",timeout=30000)
    ok("the part reached Sipho's van with his quantity (3)",await sipho.inner_text(".part:has-text('Steam valve') .qty output")=="3")
    ok("Sipho sees the selling price but not the mark-up",await sipho.locator(".part:has-text('Steam valve'):has-text('260.00')").count()==1 and await sipho.locator("text=mark-up").count()==0)
    await sipho.click(".part:has-text('Steam valve') .pd"); ok("technician's part form has no mark-up tab or cost",await sipho.locator("[data-ptab]").count()==0 and await sipho.locator("#p_cost").count()==0)
    await sipho.click("#cancelPart")
    await admin.click(".part:has-text('Steam valve') .pd"); await admin.wait_for_selector("text=Already on this van (3)"); ok("editing shows which vans already carry it",True)
    await admin.click("[data-ptab=markup]"); await admin.fill("#p_mk","40"); await admin.click("#partForm button[type=submit]"); await admin.wait_for_selector("text=Part saved",timeout=10000); await synced(admin)
    await sipho.wait_for_selector(".part:has-text('Steam valve'):has-text('280.00')",timeout=30000); ok("a new price reaches every van with the part (280.00), quantity kept",await sipho.inner_text(".part:has-text('Steam valve') .qty output")=="3")
    # admin inventory: tools, ladders and loan machines as well as stock
    ok("admin's tab is called Inventory",(await admin.inner_text("#tabVan")).strip()=="Inventory" and "Van stock" in await sipho.inner_text("#tabVan"))
    await admin.select_option("#vanTechSel",index=0); await admin.click("[data-ikind=all]")
    await admin.click("#addPart"); await admin.click("[data-pkind=loan]"); ok("loan machine form",await admin.locator("#p_loanTo").count()==1 and await admin.locator("[data-ptab]").count()==0)
    await admin.fill("#p_partNo","MX-20-001"); await admin.fill("#p_desc","Spiral mixer 20 L"); await admin.fill("#p_loanTo","Bakery A"); await shot(admin,"v2_loan.png")
    await admin.click("#partForm button[type=submit]"); await admin.wait_for_selector("text=On loan to Bakery A",timeout=10000); ok("loan machine shows who has it",True)
    await admin.click("#addPart"); await admin.click("[data-pkind=ladders]"); await admin.fill("#p_partNo","LAD-6"); await admin.fill("#p_desc","6-step ladder"); await admin.click("#partForm button[type=submit]"); await admin.wait_for_selector(".part:has-text('6-step ladder')")
    await admin.click("[data-ikind=ladders]"); ok("filter by type",await admin.locator(".part").count()==1 and "Ladders (1)" in await admin.inner_text(".chips")); await admin.click("[data-ikind=all]"); await shot(admin,"v3_inventory.png")
    # a loan machine on Sipho's van, left with a customer on a job card, then collected back
    await admin.click("#addPart"); await admin.click("[data-pkind=loan]"); await admin.fill("#p_partNo","PM-30"); await admin.fill("#p_desc","Planetary mixer 30 L")
    await admin.fill(".part:has-text('Sipho') [data-asgq]","1"); await admin.click("#partForm button[type=submit]"); await admin.wait_for_selector(".part:has-text('Planetary mixer')"); await synced(admin)
    await sipho.click("#tabVan"); await sipho.wait_for_selector(".part:has-text('Planetary mixer')",timeout=30000); ok("loan machine reached Sipho's van",True)
    await sipho.click("#tabList"); await sipho.click("#fab"); await sipho.fill("#f_customer","Bakery D"); await sipho.wait_for_selector("[data-loangive]")
    ok("job card offers the van's loan machine, not as a part",await sipho.locator("#loanBox:has-text('Planetary mixer')").count()==1)
    await sipho.check("[data-loangive]"); await sipho.click("#saveBottom"); await sipho.wait_for_selector("text=Loan machine left with the customer",timeout=10000)
    await sipho.click("#tabVan"); await sipho.wait_for_selector("text=On loan to Bakery D",timeout=10000); ok("van stock shows the machine is with the customer",True)
    await sipho.click("#tabList"); await sipho.click("#fab"); await sipho.fill("#f_customer","Bakery D"); await sipho.locator("#f_customer").blur(); await sipho.wait_for_selector("[data-loanback]",timeout=10000)
    ok("next job card at that customer offers to collect it",await sipho.locator("#loanBox:has-text('Collect back')").count()==1)
    await sipho.check("[data-loanback]"); await sipho.click("#saveBottom"); await sipho.wait_for_selector("text=Loan machine collected",timeout=10000)
    await sipho.click("#tabVan"); await sipho.wait_for_selector(".part:has-text('Planetary mixer')"); ok("collected: back on the van, not on loan",await sipho.locator("text=On loan to Bakery D").count()==0)
    await sipho.click("#tabList")
    for _ in range(2): # tidy up: the rest of the test counts Sipho's cards
        await sipho.click(".card:has-text('Bakery D')"); await sipho.click("#delAsk"); await sipho.click("#delYes"); await sipho.wait_for_selector("text=Job card deleted")
    await synced(sipho)
    # new password and switch off
    await admin.click("#tabTeam"); await admin.click(".member:has-text('Sipho') [data-resetpw]"); await admin.fill("#t_pass","brand-new-99"); await admin.click("#teamSave"); await admin.wait_for_selector("text=New password set",timeout=20000)
    await sipho.wait_for_selector("#l_user",timeout=30000); ok("new password: Sipho's phone asks him to sign in again",True)
    await login(sipho,"sipho","oven-1234"); await sipho.wait_for_selector("text=Wrong username or password",timeout=20000); ok("old password refused",True)
    await login(sipho,"sipho","brand-new-99"); await cards(sipho,2); ok("new password works and his cards are still there",True)
    await admin.click(".member:has-text('Thabo') [data-toggle]"); await admin.wait_for_selector(".member.off",timeout=20000)
    await thabo.wait_for_selector("#l_user",timeout=30000); await login(thabo,"thabo","mixer-4567"); await thabo.wait_for_selector("text=switched off",timeout=20000); ok("switched-off login is signed out and can't get back in",True)
    # developer gives a company admin a new password, and switches the other company off
    await dev.click(".member:has-text('Zululand') [data-editco]"); await dev.fill("#c_adminPass","zsp-9999"); await dev.click("#coSave"); await dev.wait_for_selector("text=Company saved",timeout=30000)
    await admin.wait_for_selector("#l_user",timeout=40000)
    ok("sign-in screen is neutral: app name, no company or Macadams logo",await admin.eval_on_selector("#coBadge","e=>e.hidden") and await admin.eval_on_selector("#macBadge","e=>e.hidden") and not await admin.eval_on_selector("#appBadge","e=>e.hidden") and await admin.inner_text("#coName")=="Job Cards")
    await shot(admin,"s_signin.png")
    await login(admin,"zspadmin","zsp-1234"); await admin.wait_for_selector("text=Wrong username or password",timeout=20000)
    await login(admin,"zspadmin","zsp-9999"); await cards(admin,3); ok("developer's new admin password works; the old one doesn't",True)
    # developer switches a whole company off, then back on
    await dev.click(".member:has-text('Zululand') [data-cooff]"); await dev.click("[data-cooffyes]"); await dev.wait_for_selector(".member.off:has-text('Zululand')",timeout=30000); await shot(dev,"off_list.png")
    await admin.wait_for_selector("text=switched off",timeout=40000); await admin.wait_for_selector("#l_user"); ok("switching a company off signs its phones out",True)
    await sipho.wait_for_selector("#l_user",timeout=40000); ok("its technicians are signed out too",True)
    await admin.wait_for_timeout(3000)
    await login(admin,"zspadmin","zsp-9999")
    try: await admin.wait_for_selector("#loginBtn:not([disabled])",timeout=40000)
    except Exception:
        await shot(admin,"stuck.png"); raise
    ok("a switched-off company can't sign in",await admin.locator("#l_user").count()==1 and await admin.locator("text=This company's access is switched off").count()>0)
    await dev.click(".member:has-text('Zululand') [data-coon]"); await dev.wait_for_selector(".member:not(.off):has-text('Zululand')",timeout=30000)
    await login(admin,"zspadmin","zsp-9999"); await cards(admin,3); ok("switched back on: the admin signs in and the job cards are all still there",True)
    # companies made under the old built-in developer login carry over to a new developer password
    octx,old=await page(b)
    await old.wait_for_selector("#l_user")
    await old.evaluate("""async()=>{const oc=clubOf(NT.bytesToHex(NT.sha256(new TextEncoder().encode('mjc-developer|macadams-jobcards|v2'))));
      const sk=NT.bytesToHex(NT.generateSecretKey());await sendDoc('companies/oldco1',{name:'Old Test Co',details:'',adminName:'Old Admin',adminUser:'oldadmin',adminId:'u1',active:true,sk,createdAt:Date.now()},Date.now(),oc)}""")
    await login(old,"admin","brand-new-dev-pass"); await old.wait_for_selector(".member:has-text('Old Test Co')",timeout=40000); ok("old companies carry over to the new developer password",True)
    left=None
    for _ in range(20):
        left=await old.evaluate("""async()=>{const oc=clubOf(NT.bytesToHex(NT.sha256(new TextEncoder().encode('mjc-developer|macadams-jobcards|v2'))));
          const evs=await rpool().querySync(RELAYS,{kinds:[REC_KIND],authors:[oc.pk],'#t':[APP_T]},{maxWait:4000});let n=0;
          for(const e of evs){try{const r=await readEv(e,oc);if(r&&r.p.startsWith('companies/')&&r.d)n++}catch(_){}}return n}""")
        if left==0: break
        await old.wait_for_timeout(1000)
    ok("and are cleared from the old developer space",left==0,str(left))
    await old.click("#settingsBtn"); await old.click("#signOut"); await old.evaluate("localStorage.clear();indexedDB.deleteDatabase('bakery-jobcards')"); await old.reload()
    await login(old,"admin","brand-new-dev-pass"); await old.wait_for_selector(".member:has-text('Old Test Co')",timeout=40000); ok("after signing in again (even on a wiped phone) the carried-over company is still there",True)
    # the admin signs in on a second phone and gets everything
    a2ctx,admin2=await page(b); await login(admin2,"zspadmin","zsp-9999"); await cards(admin2,3); ok("admin signing in on another phone gets all the job cards",True)
    # black box: the developer sees who did what in a company
    await admin2.click("#settingsBtn"); await admin2.click("#signOut"); await admin2.wait_for_selector("#l_user",timeout=30000)
    await dev.click(".member:has-text('Zululand') [data-bbco]"); await dev.wait_for_selector(".bblist",timeout=30000)
    txt=await dev.inner_text(".bblist")
    for what in ["Signed in","Created job card","Failed sign-in","Added a login","Changed a password","Switched a login off","Signed out"]:
        ok(f"black box shows: {what}",what in txt)
    ok("black box says who and on which phone",("Sipho" in txt) and ("phone " in txt))
    ok("company phones never download the black box",await admin.evaluate("[...db.entries()].every(([p])=>!p.startsWith('log'))"))
    await dev.select_option("#bbKind","logins"); n1=await dev.locator(".bbrow").count(); ok("filter: logins only",n1>0 and "Created job card" not in await dev.inner_text(".bblist"))
    if SHOTS: await shot(dev,"blackbox.png")
    # forgotten developer password: a wrong one first, then a new password set on the developer's own phone
    await dev.click("#bbBack"); await dev.click("#settingsBtn"); await dev.click("#signOut"); await dev.wait_for_selector("#l_user")
    await login(dev,"admin","i-forgot-it-99"); await dev.wait_for_selector("#addCo",timeout=20000); await dev.click("#settingsBtn"); await dev.click("#signOut"); await dev.wait_for_selector("#l_user")
    await dev.click("#goDevReset"); await dev.fill("#r_pass","new-dev-pass-2026"); await dev.fill("#r_pass2","new-dev-pass-2027"); await dev.click("#devResetBtn"); await dev.wait_for_selector("text=don't match"); ok("new password typed twice must match",True)
    await dev.fill("#r_pass2","new-dev-pass-2026"); await shot(dev,"d_reset.png"); await dev.click("#devResetBtn"); await dev.wait_for_selector("text=moved over",timeout=30000)
    ok("forgot password: companies moved to the new developer password",await dev.locator(".member").count()==2); await synced(dev)
    fctx,fresh=await page(b); await fresh.wait_for_selector("#l_user"); ok("no 'forgot password' on a phone that isn't the developer's",await fresh.locator("#goDevReset").count()==0)
    await login(fresh,"admin","new-dev-pass-2026"); await fresh.wait_for_function("document.querySelectorAll('.member').length===2",timeout=40000); ok("the new password brings the companies up on another phone too",True)
    # developer list lost for good: a new developer password, and the companies link themselves back
    ectx,dev2=await page(b); await login(dev2,"admin","started-over-2026"); await dev2.wait_for_selector("#addCo",timeout=20000); ok("a new developer password starts with no companies",await dev2.locator(".member").count()==0)
    await dev2.click("#settingsBtn"); code=(await dev2.inner_text("#devCode")).strip(); ok("developer code shows in Settings",len(code)==64)
    lctx=await b.new_context(viewport={"width":400,"height":860}); lp=await lctx.new_page(); lp.on("pageerror",lambda e:errors.append(str(e))); await lp.goto(URL+"&devpk="+code)
    await login(lp,"zspadmin","zsp-9999"); await synced(lp); await lp.wait_for_timeout(6500)
    await dev2.click("#signOut"); await login(dev2,"admin","started-over-2026"); await dev2.wait_for_selector(".member:has-text('Zululand')",timeout=30000)
    ok("the company linked itself back to the developer",await dev2.locator(".member").count()==1)
    await dev2.click(".member:has-text('Zululand') [data-editco]"); ok("its details came with it",await dev2.locator("text=Username: zspadmin").count()==1 and await dev2.input_value("#c_name")=="Zululand Service Providers")
    await dev2.fill("#c_adminPass","zsp-7777"); await dev2.click("#coSave"); await dev2.wait_for_selector("text=Company saved",timeout=30000); ok("the developer can manage a linked company again (new admin password)",True)
    # languages: Sipho works in Portuguese, the office reads English (a stand-in translator in the test)
    FAKE="window.TR_FAKE=(t,f,to)=>'['+to+'] '+t"
    sctx=await b.new_context(viewport={"width":400,"height":860}); await sctx.add_init_script(FAKE); sp=await sctx.new_page(); sp.on("pageerror",lambda e:errors.append(str(e))); await sp.goto(URL)
    await sp.wait_for_selector("#langSelLogin"); await sp.select_option("#langSelLogin","pt"); await sp.wait_for_selector("#loginBtn:has-text('Entrar')",timeout=15000); ok("sign-in screen switches to Portuguese",True)
    await login(sp,"sipho","brand-new-99"); await sp.wait_for_selector(".card",timeout=40000)
    ok("app screens in Portuguese for the technician","Fichas" in await sp.inner_text("#tabList") and "Stock da carrinha" in await sp.inner_text("#tabVan"),await sp.inner_text(".tabbar"))
    await sp.click("#settingsBtn"); ok("translator section in Settings",await sp.locator("text=Tradutor pronto").count()>=1); await shot(sp,"t1_settings_pt.png"); await sp.click("[data-go=list]")
    await sp.click("#fab"); await sp.fill("#f_customer","Padaria Beira"); await sp.fill("#f_fault","Forno não aquece"); await sp.fill("#f_work","Trocámos a resistência"); await sp.fill("#f_timeIn","08:00"); await sp.fill("#f_timeOut","09:00")
    await shot(sp,"t2_form_pt.png"); await sp.click("#saveBottom"); await sp.wait_for_selector("#pdfOne")
    ok("technician sees his own words, not a translation",await sp.locator("p:has-text('Forno não aquece')").count()==1 and await sp.locator(".trnote").count()==0)
    await sp.wait_for_function("S.cards.some(c=>c.customer==='Padaria Beira'&&c.tr&&c.tr.to==='en')",timeout=20000); ok("his phone made the English version",True); await synced(sp); await shot(sp,"t3_detail_pt.png")
    actx=await b.new_context(viewport={"width":400,"height":860}); ap=await actx.new_page(); ap.on("pageerror",lambda e:errors.append(str(e))); await ap.goto(URL)
    await login(ap,"zspadmin","zsp-7777"); await ap.wait_for_selector(".card:has-text('Padaria Beira')",timeout=40000); await ap.click(".card:has-text('Padaria Beira')")
    ok("admin reads it in English",await ap.locator("p:has-text('[en] Forno não aquece')").count()==1 and await ap.locator("text=Translated from Português").count()==1)
    await shot(ap,"t4_admin_en.png"); await ap.click("[data-showorig]"); ok("admin can see the original",await ap.locator("p:has-text('Forno não aquece')").count()==1 and await ap.locator("p:has-text('[en]')").count()==0); await ap.click("[data-showorig]")
    txt=await ap.evaluate("jobText(S.cards.find(c=>c.customer==='Padaria Beira'))"); ok("WhatsApp text and PDFs use the company language (English)","[en] Trocámos a resistência" in txt,txt[:120])
    await ap.click("#editOne"); ok("admin edits the English version",await ap.input_value("#f_fault")=="[en] Forno não aquece"); await ap.fill("#f_notes","Customer happy"); await ap.click("#saveTop"); await ap.wait_for_selector("#pdfOne"); await synced(ap)
    await sp.wait_for_selector("p:has-text('[pt] Customer happy')",timeout=30000); ok("the admin's English note reaches the technician in Portuguese",await sp.locator("text=Traduzido de Inglês").count()==1)
    await shot(sp,"t5_back_pt.png")
    # company server: ZSP pairs its own server; its phones sync through it and it keeps everything
    import urllib.request, http.cookiejar, tempfile
    sd=tempfile.mkdtemp(); srv=subprocess.Popen(["node",os.path.join(os.path.dirname(HERE),"server","server.js")],env={**os.environ,"PORT":"8792","DATA_DIR":sd,"MIRROR_RELAYS":"ws://localhost:7447","PUBLIC_ADDRESS":"ws://localhost:8792","JCS_UPDATES":"0"},stdout=subprocess.DEVNULL)
    try:
        cj=http.cookiejar.CookieJar(); op=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
        def sv(path,body=None):
            for _ in range(40):
                try: return json.loads(op.open(urllib.request.Request("http://localhost:8792"+path,data=json.dumps(body).encode() if body is not None else None,method="POST" if body is not None else "GET"),timeout=10).read())
                except urllib.error.URLError: time.sleep(0.25)
        code=sv("/admin/api/status")["code"]
        await asyncio.sleep(4) # the server posts where it is
        await ap.click("#settingsBtn"); await ap.fill("#srv_code","AAAA-BBBB"); await ap.click("#srvPair"); await ap.wait_for_selector("text=No server found with that code",timeout=30000); ok("an unknown code finds no server",True)
        await ap.fill("#srv_code",code.lower().replace("-"," ")); await shot(ap,"s1_server_pair.png"); await ap.click("#srvPair"); await ap.wait_for_selector("text=records are on the server",timeout=60000)
        ok("admin connected the company to its server with just the code",await ap.locator("text=This company syncs through its own server").count()==1)
        st=sv("/admin/api/status"); ok("server lists the company and holds its records",st["companies"][0]["name"].startswith("Zululand") and st["companies"][0]["records"]>=10,st["companies"])
        await sp.wait_for_function("RELAYS.includes('ws://localhost:8792')",timeout=30000); ok("the technician's phone picked up the company server by itself",True)
        before=sv("/admin/api/status")["records"]
        await sp.click("[data-go=list]") if await sp.locator("[data-go=list]").count() else None
        await sp.click("#tabList"); await sp.click("#fab"); await sp.fill("#f_customer","Server Test Bakery"); await sp.click("#saveBottom"); await sp.wait_for_selector("#pdfOne"); await synced(sp)
        await asyncio.sleep(2); ok("a new job card lands on the server",sv("/admin/api/status")["records"]>before)
        r=sv("/admin/api/backup",{}); ok("server backup made",r and r["name"].endswith(".jobcards.gz"))
        # on the server's own PC: the server's page is the app; the company admin signs in and gets a Server tab
        pctx=await b.new_context(viewport={"width":1100,"height":860}); pc=await pctx.new_page(); pc.on("pageerror",lambda e:errors.append(str(e)))
        await pc.goto("http://localhost:8792/?relay=ws://localhost:7447"); await login(pc,"zspadmin","zsp-7777"); await pc.wait_for_selector("#tabServer:not([hidden])",timeout=30000)
        ok("on the server PC the admin gets a Server tab, one window",await pc.title()=="Workforce")
        await pc.click("#tabServer"); await pc.wait_for_selector("text=is on this server",timeout=20000); await shot(pc,"s2_server_tab.png")
        t0=sv("/admin/api/status")["lastBackup"]; await asyncio.sleep(0.05); await pc.click("#pcBackup"); await pc.wait_for_selector("text=Backup made",timeout=20000); ok("back up from the Server tab",sv("/admin/api/status")["lastBackup"]>t0)
        ok("techs don't get the Server tab",await sp.locator("#tabServer:not([hidden])").count()==0)
    finally: srv.terminate()
    await b.close()
relay=subprocess.Popen(["node",os.path.join(HERE,"relay.js"),"7447"],stdout=subprocess.DEVNULL)
web=subprocess.Popen([sys.executable,"-m","http.server","8793","-d",os.path.join(ROOT,"www")],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(1.2)
try: asyncio.run(main())
finally: relay.terminate(); web.terminate()
print("PAGE ERRORS:",errors or "none"); print(f"{sum(results)}/{len(results)} passed"); sys.exit(0 if all(results) and not errors else 1)
