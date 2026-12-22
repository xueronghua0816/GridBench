"""Build GridBench with the Windows .NET Framework compiler and the Python standard library."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import urllib.request
import portable
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

ROOT = Path(__file__).resolve().parents[1]
BUILD, DIST = ROOT / "build", ROOT / "dist"
UI, HOST = ROOT / "src/ui", ROOT / "src/desktop"
SDK, DATA = ROOT / "sdk", ROOT / "data"
WV = "1.0.4402.50"
CPY = portable.SPEC["python"]["version"]
PACKAGES = (
    (f"https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/{WV}/microsoft.web.webview2.{WV}.nupkg",
     "ce932a5fc2e49a050839434eec3d31f8ff0b7cb8e2ffcc79cb541b256f4b1f2b"),
)
TRAINER_FILES = ("worker.py","planning.py","probe.py","experiment.py","journal.py","fit.py","teacher_gpu.py",
                 "gpu_flow.py","physics.py","dispatch.py","stochastic.py","config/experiment.json",
                 "config/study.json","data/case33.json","data/pairs.npy",
                 "adp33/__init__.py","adp33/core.py","adp33/grid.py","adp33/learning.py",
                 "adp33/neural.py","adp33/physical.py","adp33/policy.py",
                 "adp33/refresh.py","adp33/teacher.py")
SUITE_SHA = "54486cca0b62a1b5c9c31292b9fb0d0c4133214ab4c635bfa7d4804ec0da27ae"
CSS = ("base.css", "sections.css", "analysis.css", "mobile.css", "desktop.css","training.css")
SCRIPTS = ("engine.js", "inference.js", "shell.js", "access.js", "setup.js", "charts.js",
           "compare.js", "config.js", "declaration.js", "export.js", "info.js",
           "scenarios.js", "catalog.js", "training.js", "progress.js", "desktop.js")
SDK_FILES = ("gb_run.py", "gb_model.py", "gb_search.py", "policy.py", "value_policy.py",
             "gb_decide.m", "gb_plan.m", "README.md", "actions_example.csv")
def sha(b):
    return hashlib.sha256(b).hexdigest()

def text(p):
    return p.read_text(encoding="utf-8-sig")

def json_text(o):
    return json.dumps(o, ensure_ascii=False, allow_nan=False, separators=(",", ":"))

def get_package(url, checksum, offline):
    path = BUILD / "packages" / url.rsplit("/", 1)[-1]
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.is_file():
        if offline:
            raise FileNotFoundError(f"Required build dependency missing: {path}")
        print(f"Downloading {url}", flush=True)
        with urllib.request.urlopen(url, timeout=100) as resp:
            blob = resp.read()
        if sha(blob) != checksum:
            raise RuntimeError(f"Unexpected dependency digest for {url}")
        path.write_bytes(blob)
    if sha(path.read_bytes()) != checksum:
        raise ValueError(f"Incorrect SHA-256 for {path}. Check the source and download again.")
    return path

def put(z, name, blob, stored=False):
    info = ZipInfo(name, (2026, 12, 1, 0, 0, 0))
    z.writestr(info, blob, compress_type=ZIP_STORED if stored else ZIP_DEFLATED)

def bind_data(licenses):
    suite = (DATA/"suite.json").read_bytes()
    pack = (DATA/"baseline.json").read_bytes()
    if sha(suite) != SUITE_SHA or sha(pack) != "3e0a03e89c7ee8aa5a2c6091e367206f14371262fd8d6d4a850608c1625a25f4":
        raise ValueError("Standard suite or recorded baselines changed. Recheck their pairing.")
    valuetape = (DATA/"value_example.gb.json").read_bytes()
    sample = json.loads((DATA/"sample.gb.json").read_bytes())
    value = json.loads(valuetape)
    for record, policy in [(sample, "policy.py"), (value, "value_policy.py")]:
        if record["suite_id"] != SUITE_SHA or record["policy_sha256"] != sha((SDK/policy).read_bytes()):
            raise ValueError(f"Sample and policy mismatch for {policy}")
    return {
        "version": text(ROOT/"VERSION").strip(), "suite_id":SUITE_SHA,
        "suiteRaw":suite.decode(), "baseline_id":sha(pack+valuetape),
        "baseline":json.loads(pack), "sample":sample, "value_run":value,
        "helper_id":sha((SDK/"gb_search.py").read_bytes()), "python":text(SDK/"policy.py"),
        "value_model":text(SDK/"value_policy.py"), "matlab":text(SDK/"gb_decide.m"),
        "icons":json.loads(text(UI/"icons.json")), "licenses":licenses,
        "runtime":CPY, "webview":WV,"portable":portable.description()
    }

def build_html(data):
    css = "\n".join(text(UI/name) for name in CSS)
    js = "\n".join(text(UI/name) for name in SCRIPTS)
    shell = text(UI/"shell.html").replace("/*CSS*/", css)
    shell = shell.replace("/*JS*/", js + "\nrender();\nconnectDesktop();\n")
    program = shell.split("<script>\n", 1)[1].split("</script>",1)[0]
    digest = base64.b64encode(hashlib.sha256(("\n"+program).encode()).digest()).decode()
    shell = shell.replace("script-src 'unsafe-inline'", "script-src 'sha256-"+digest+"'")
    shell = shell.replace("/*DATA*/",json_text(data).replace("<", r"\u003c"))
    return shell.encode()

def build_archive(wvfile, pyfile):
    libs = BUILD/"lib"
    libs.mkdir(parents=True, exist_ok=True)
    with ZipFile(wvfile) as wv, ZipFile(pyfile) as py:
        licenses = {"GridBench":text(ROOT/"LICENSE"),
                    "数据与模型":text(DATA/"README.md"),
                    "pandapower":text(ROOT/"licenses/LICENSE-pandapower.txt"),
                    "Lucide":text(ROOT/"licenses/lucide-LICENSE.txt"),
                    "Microsoft WebView2 SDK":wv.read("LICENSE.txt").decode("utf-8-sig")+"\n"+wv.read("NOTICE.txt").decode("utf-8-sig"),
                    "Python":py.read("LICENSE.txt").decode("utf-8-sig")}
        for dll in ("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll"):
            (libs/dll).write_bytes(wv.read("lib/net462/"+dll))
        (libs/"WebView2Loader.dll").write_bytes(wv.read("runtimes/win-x64/native/WebView2Loader.dll"))
    data = bind_data(licenses)
    html = build_html(data)
    (BUILD/"index.html").write_bytes(html)
    license = "\n\n".join(k+"\n\n"+v for k,v in licenses.items())
    license += "\n\n"+portable.notices(portable.ALL[1:])
    (DIST/"THIRD-PARTY-NOTICES.txt").write_text(license, encoding="utf-8")
    with ZipFile(BUILD/"trainer.zip", "w") as tr:
        for name in TRAINER_FILES:
            data=(ROOT/"trainer"/name).read_bytes()
            if name.endswith(".py"):compile(data, name, "exec")
            if name=="data/pairs.npy" and sha(data)!="4fe22cc7282259ff4b2c1a54caeb46eaf4397c4bca7d3f4f28cc9ac5e6887f04":
                raise ValueError("SOC pairs changed")
            put(tr,name,data)
    with ZipFile(BUILD/"payload.zip", "w") as z:
        put(z, "runtimes.json", json_text(portable.descriptor()).encode())
        put(z, "trainer.zip", (BUILD/"trainer.zip").read_bytes(), True)
        put(z, "index.html", html)
        put(z, "python.zip", pyfile.read_bytes(), True)
        for name in ("Microsoft.Web.WebView2.Core.dll","Microsoft.Web.WebView2.WinForms.dll","WebView2Loader.dll"):
            put(z, name, (libs/name).read_bytes())
        for name in SDK_FILES:
            put(z,"sdk/"+name,(SDK/name).read_bytes())
        for name in ("sample.gb.json","value_example.gb.json","suite.json"):
            put(z, "sdk/"+name,(DATA/name).read_bytes())
        put(z,"sdk/suite.sha256",(SUITE_SHA+"\n").encode())
        put(z,"sdk/DATA-NOTICE.md",(DATA/"README.md").read_bytes())
        put(z,"sdk/LICENSE-pandapower.txt",(ROOT/"licenses/LICENSE-pandapower.txt").read_bytes())
        put(z,"sdk/LICENSE.txt",(ROOT/"LICENSE").read_bytes())
    with ZipFile(BUILD/"payload.zip") as z, ZipFile(DIST/"GridBench-SDK.zip","w") as out:
        for k in z.namelist():
            if k.startswith("sdk/"):
                put(out,"GridBench-SDK/"+k[4:],z.read(k))
    print("Offline interface %.1f MiB" % (len(html)/1048576))

def compile_exe():
    if os.name!="nt":
        raise SystemExit("EXE builds require 64-bit Windows.")
    framework=Path(os.environ["WINDIR"])/"Microsoft.NET"/"Framework64"/"v4.0.30319"
    compiler=framework/"csc.exe"
    output=DIST/"GridBench.exe"
    csc=[str(compiler),"/nologo","/noconfig","/nostdlib+","/optimize+","/warn:4","/warnaserror+",
         "/target:winexe","/platform:x64","/codepage:65001","/filealign:512",
         "/out:"+str(output),"/win32manifest:"+str(HOST/"app.manifest"),
         "/win32icon:"+str(HOST/"GridBench.ico"),
         "/resource:"+str(BUILD/"payload.zip")+",GridBench.payload.zip"]
    for name in ("mscorlib","System","System.Core","System.Drawing","System.Windows.Forms","System.Xml",
                 "System.IO.Compression","System.IO.Compression.FileSystem","System.Runtime.Serialization","System.Net.Http"):
        csc.append("/reference:"+str(framework/(name+".dll")))
    for name in ("Microsoft.Web.WebView2.Core.dll","Microsoft.Web.WebView2.WinForms.dll"):
        csc.append("/reference:"+str(BUILD/"lib"/name))
    for resource,path in portable.embedded():
        csc.append("/resource:"+str(path)+","+resource)
    csc.extend(str(p) for p in sorted(HOST.glob("*.cs")))
    subprocess.run(csc, cwd=ROOT, check=True)
    print(f"{output}  {output.stat().st_size / 1048576:.2f} MiB\nSHA-256 {sha(output.read_bytes())}")

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline",action="store_true",help="Require cached downloads with matching digests")
    parser.add_argument("--assets-only",action="store_true",help="Only assemble resources for testing")
    args=parser.parse_args()
    DIST.mkdir(exist_ok=True)
    paths=[get_package(url,digest,args.offline) for url,digest in PACKAGES]
    portable.prepare(args.offline)
    build_archive(*paths, portable.location(portable.SPEC["python"]))
    if not args.assets_only:
        compile_exe()

if __name__=="__main__":
    main()

