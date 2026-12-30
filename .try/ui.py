import subprocess,re,time,os
from PIL import Image
import xml.etree.ElementTree as E
A="demo.vidya.app"; os.makedirs("out",exist_ok=True)
def sh(*a): return subprocess.run(["adb",*a],capture_output=True).stdout
def nodes():
    for _ in range(6):
        x=sh("shell","uiautomator dump /sdcard/d.xml >/dev/null; cat /sdcard/d.xml").decode(errors="ignore")
        try: return list(E.fromstring(x[x.index("<?xml"):]).iter("node"))
        except Exception: time.sleep(2)
    return []
def words(): return [n.get("text") or n.get("content-desc") for n in nodes() if n.get("text") or n.get("content-desc")]
def tap(what,wait=30):
    end=time.time()+wait
    while time.time()<end:
        for n in nodes():
            w=n.get("text")+"|"+n.get("content-desc")
            if what in w.split("|") or (what.endswith("*") and what[:-1] in w):
                a,b,c,d=map(int,re.findall(r"\d+",n.get("bounds"))); sh("shell","input","tap",str((a+c)//2),str((b+d)//2)); time.sleep(2.5); return True
        time.sleep(1.5)
    print("NOT FOUND",what,words(),flush=True); return False
def snap(name):
    open("s.png","wb").write(sh("exec-out","screencap","-p"))
    Image.open("s.png").convert("RGB").save(f"out/app-{name}.png"); print("WORDS",name,words(),flush=True)
def text(t):
    for x in t: sh("shell","input","text",x); time.sleep(0.12)
    time.sleep(0.6)
def down(): sh("shell","input","swipe","540","1900","540","700","600"); time.sleep(2)
def up():
    for _ in range(4): sh("shell","input","swipe","540","800","540","2000","150"); time.sleep(0.6)
    time.sleep(1)
def back(): tap("Back",8); time.sleep(1)
def field(k):
    F=[n for n in nodes() if n.get("class","").endswith("EditText")]
    a,b,c,d=map(int,re.findall(r"\d+",F[k].get("bounds"))); sh("shell","input","tap",str(a+200),str((b+d)//2)); time.sleep(1.5)
def login(number):
    sh("shell","am","force-stop",A); sh("shell","pm","clear",A); sh("shell","pm","grant",A,"android.permission.POST_NOTIFICATIONS")
    sh("shell","monkey","-p",A,"1"); time.sleep(12)
    tap("Parent or staff",60); field(0); text(number); field(1); text("Demo-School-1"); sh("shell","input","keyevent","66"); time.sleep(9)
def whole(name,n=3):
    snap(name)
    for i in range(1,n+1): down(); snap(f"{name}-{i}")
    up()
def part(f):
    try: f()
    except Exception as x: print("STOPPED",f.__name__,repr(x)); snap("stopped-"+f.__name__)
def teacher():
    login("100004"); whole("teacher-home",4)
    down(); tap("Open class 5-A*"); time.sleep(3); whole("teacher-class",2)
    for t,n in [("New assignment","new"),("Attendance","attendance"),("Assignments","assignments"),("Students","students"),("Timetable","timetable")]:
        if tap(t,12): time.sleep(2); snap("teacher-class-"+n); back(); up()
    snap("teacher-class-again"); back(); tap("Menu",10); snap("teacher-menu")
def admin():
    login("100001"); whole("admin-home",4); down(); tap("Open class 5-A*",15); time.sleep(3); whole("admin-class",2)
    if tap("Message*",10): snap("admin-class-message")
def principal(): login("100002"); whole("principal-home",1); tap("Open class 5-A*",15); time.sleep(3); snap("principal-class")
def accountant(): login("100003"); whole("accountant-home",2); down(); tap("Open class 5-A*",15); time.sleep(3); snap("accountant-class")
def driver(): login("100005"); whole("driver-home",1)
def parent(): login("100007"); whole("parent-home",1); tap("Notifications*",10); snap("parent-messages")
time.sleep(15)
for _ in range(20):
    if "Wait" in words(): tap("Wait",5); time.sleep(8)
    else: break
for k in ("animator_duration_scale","transition_animation_scale","window_animation_scale"): sh("shell","settings","put","global",k,"0")
sh("reverse","tcp:8900","tcp:8900")
import sys
for f in (teacher,admin,principal,accountant,driver,parent):
    if len(sys.argv)<2 or f.__name__ in sys.argv[1:]: part(f)
