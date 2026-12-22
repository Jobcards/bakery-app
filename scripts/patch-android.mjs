// Run after `npx cap add android`: camera permission and a version number that goes up every build,
// so a new APK installs over the old one and keeps the job cards on the phone.
import { readFileSync, writeFileSync, cpSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
// Icon and splash screen: the flexing arm for Workforce (the Macadams version), the clipboard for the general Job Cards version
const FLAVOR = process.env.FLAVOR === "general" ? "general" : "macadams";
cpSync(FLAVOR === "general" ? "resources/android-general" : "resources/android-workforce", "android/app/src/main/res", { recursive: true });
const man = "android/app/src/main/AndroidManifest.xml";
let m = readFileSync(man, "utf8");
if (!m.includes("android.permission.CAMERA")) {
  m = m.replace("</manifest>", '    <uses-permission android:name="android.permission.CAMERA" />\n</manifest>');
  writeFileSync(man, m);
}
const gradle = "android/app/build.gradle";
let g = readFileSync(gradle, "utf8");
const code = parseInt(process.env.BUILD_NUMBER || "1", 10);
// the Google Play build is marked "-play": Play installs its updates, so it never offers an APK download
const PLAY = process.env.PLAY === "1";
g = g.replace(/versionCode \d+/, `versionCode ${code}`).replace(/versionName "[^"]*"/, `versionName "1.0.${code}${PLAY ? "-play" : ""}"`);
// Always sign with our own key (ci/signing.keystore.enc), never a throwaway one, so a new APK installs over the old app
const ks = process.env.SIGNING_KEYSTORE;
if (ks && !g.includes("SIGNING_KEYSTORE")) {
  g = g.replace(/android\s*\{/, `android {
    signingConfigs {
        debug {
            storeFile file(System.getenv("SIGNING_KEYSTORE"))
            storePassword "android"
            keyAlias "androiddebugkey"
            keyPassword "android"
        }
        release {
            storeFile file(System.getenv("SIGNING_KEYSTORE"))
            storePassword "android"
            keyAlias "androiddebugkey"
            keyPassword "android"
        }
    }`);
  // the Play bundle is a release build, signed with the same key as the APKs (so Play can update phones that have the APK)
  g = g.replace(/buildTypes\s*\{\s*release\s*\{/, (x) => x + "\n            signingConfig signingConfigs.release");
  if (!g.includes("signingConfig signingConfigs.release")) throw new Error("Couldn't set the release signing");
}
writeFileSync(gradle, g);
// Print button: our own small plugin (native/PrintPlugin.java), registered in MainActivity
mkdirSync("android/app/src/main/java/app/jobcards/print", { recursive: true });
cpSync("native/PrintPlugin.java", "android/app/src/main/java/app/jobcards/print/PrintPlugin.java");
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const act = walk("android/app/src/main/java").find((f) => f.endsWith("MainActivity.java"));
if (!act) throw new Error("MainActivity.java not found");
let a = readFileSync(act, "utf8");
if (!a.includes("PrintPlugin")) {
  a = a.replace(/public class MainActivity extends BridgeActivity\s*\{\s*\}/, `public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(app.jobcards.print.PrintPlugin.class);
        super.onCreate(savedInstanceState);
    }
}`);
  if (!a.includes("PrintPlugin")) throw new Error("Couldn't add the print plugin to MainActivity");
  writeFileSync(act, a);
}
console.log(`Android patched (${FLAVOR}): versionCode ${code}`);
