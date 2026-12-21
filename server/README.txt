JOB CARDS - COMPANY SERVER
==========================

One server per company (or one for several companies - each one only ever sees
its own information). The company's phones sync through it, and it keeps a full
copy of everything with a backup every night. Only companies you pair with it
can use it. The job cards are encrypted on the phones; the server stores them
but can't read them.

FIRST TIME (Windows PC)
1. Install Node.js (the LTS version) from https://nodejs.org - click Next
   through the installer.
2. Unzip this folder somewhere it can stay, e.g. C:\JobCardsServer
3. Double-click "Start Server.bat".
   If Windows Firewall asks, tick "Private networks" and click "Allow access".
4. On this PC open http://localhost:8080 in Chrome or Edge and choose a
   password for the server's page.

ADD A COMPANY
5. The server's page shows a 6-number pairing code and the server address.
6. On the company admin's phone: Settings > Company server. Type the server
   address and the code, then tap "Connect to the server".
   Everything on the admin's phone is copied to the server, and all of that
   company's phones start syncing through it by themselves.
   Each code works once. Press "New code" for the next company.

BACKUPS
- A backup is made every night at 2am and kept for 30 days, in the
  "data\backups" folder.
- "Back up now" makes one straight away. "Download" saves a copy - put it on a
  USB stick or in Google Drive as well.
- "Restore from a backup file" puts everything back, e.g. on a new PC.
  Newer changes are kept.

GOOD TO KNOW
- Keep the black window open. Closing it stops the server. Phones keep working
  (they also sync through the public relays) and catch up when it's back.
- Everything is in the "data" folder. Don't delete it.
- The server also copies in whatever the company's phones sent through the
  public relays, so nothing is missed while it was off.
- Phones on the same Wi-Fi reach it at the "Server address on Wi-Fi". To reach
  it over mobile data the PC needs an address on the internet - ask for the
  next step when you're ready.
- The app itself also runs on this PC: http://localhost:8080/app/
