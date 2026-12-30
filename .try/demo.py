"""Fills the demo school ABC with a normal school day, for pictures of the new pages. Only against a server for trying."""
import json, sys, urllib.request, urllib.error, uuid
from datetime import datetime, timedelta, timezone
API = "http://127.0.0.1:%s/api/v1" % (sys.argv[1] if len(sys.argv) > 1 else "8900")
IST = timezone(timedelta(hours=5, minutes=30)); now = datetime.now(IST); today = now.date().isoformat()

def call(method, path, token="", body=None):
    r = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode())
    r.add_header("content-type", "application/json")
    if token: r.add_header("authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(r) as a: t = a.read(); return json.loads(t) if t else None
    except urllib.error.HTTPError as e: sys.exit(f"{method} {path}: {e.code} {e.read().decode()[:300]}")

def login(number, password="Demo-School-1"):
    return call("POST", "/auth/login", body={"number": number, "password": password})["access_token"]

admin, kavita = login("100001"), login("100004")
me = call("GET", "/me", kavita)["id"]
classes = {}
def section(cls, names):
    if not any(c["name"] == cls for c in call("GET", "/classes", admin)):
        call("POST", "/classes", admin, {"name": cls, "sections": names})
    for c in call("GET", "/classes", admin):
        if c["name"] == cls:
            have = [s["name"] for s in c["sections"]]
            for n in names:
                if n not in have: call("POST", f"/classes/{c['id']}/sections", admin, {"name": n})
    for c in call("GET", "/classes", admin):
        for s in c["sections"]: classes[f"{c['name']}-{s['name']}"] = s["id"]
for cls, names in [("5", ["A", "B"]), ("6", ["A", "B"]), ("7", ["A"]), ("8", ["A"])]: section(cls, names)

def staff(id, name):
    a = call("POST", "/staff", admin, {"id": id, "name": name, "role": "Teacher", "phone": ""})["logins"][0]
    old = a["password"]
    number = str(a.get("number") or a.get("login_number"))
    t = login(number, old)
    call("POST", "/auth/change-password", t, {"old_password": old, "new_password": "Demo-School-1"})
    t = login(number); return call("GET", "/me", t)["id"], t, number
ravi, ravi_t, ravi_n = staff("T2", "Ravi Shankar"); meena, meena_t, _ = staff("T3", "Meena Joshi"); arun, arun_t, _ = staff("T4", "Arun Verma")

names = iter("Priya Rohan Anita Vikram Neha Suresh Pooja Rahul Kiran Deepak Lata Mohan Sita Arjun Gita Varun Rekha Nitin Usha Manoj Divya Sanjay Kavya Ajay".split())
for i, sec in enumerate(["5-A"] * 6 + ["5-B"] * 5 + ["6-A"] * 5 + ["6-B"] * 4 + ["7-A"] * 4):
    n = next(names)
    call("POST", "/students", admin, {"id": str(1100 + i), "name": n + " Sharma", "class": sec.split("-")[0], "section": sec.split("-")[1],
        "roll": str(i + 1), "parent": "Parent of " + n, "phone": f"98765{10000 + i}"})

S = {}
for en, hi in [("Maths", "गणित"), ("Hindi", "हिंदी"), ("English", "अंग्रेज़ी"), ("Science", "विज्ञान")]:
    S[en] = call("POST", "/subjects", admin, {"name": en, "name_hi": hi})["id"]
who = {  # class teacher, then who teaches what
    "5-A": (me, {"Maths": me, "Hindi": ravi, "English": meena, "Science": arun}),
    "5-B": (ravi, {"Maths": me, "Hindi": ravi, "English": meena, "Science": arun}),
    "6-A": (meena, {"Maths": me, "Hindi": ravi, "English": meena, "Science": arun}),
    "6-B": (arun, {"Maths": ravi, "Hindi": ravi, "English": meena, "Science": arun}),
    "7-A": (None, {"Science": arun, "English": meena}),
}
for sec, (lead, subjects) in who.items():
    call("PUT", f"/sections/{classes[sec]}/teachers", admin, {"class_teacher": lead, "subjects": [{"subject_id": S[k], "user_id": v} for k, v in subjects.items()]})

# The second period runs just now, whenever this is tried
begin = max(now - timedelta(minutes=70), now.replace(hour=0, minute=5))
begin = min(begin, now.replace(hour=23, minute=58) - timedelta(minutes=5 * 45 + 20)).replace(second=0, microsecond=0)
times, t = [], begin
for name, minutes, brk in [("1", 45, False), ("2", 45, False), ("Lunch", 20, True), ("3", 45, False), ("4", 45, False), ("5", 44, False)]:
    times.append({"name": name, "starts_at": t.strftime("%H:%M"), "ends_at": (t + timedelta(minutes=minutes)).strftime("%H:%M"), "is_break": brk}); t += timedelta(minutes=minutes)
have = call("GET", "/timetable", admin)
if have["periods"]: print("periods there already", have["periods"][0])
p = [x["id"] for x in call("PUT", "/timetable/periods", admin, {"version": have["periods_version"], "periods": times})["periods"] if not x.get("is_break")]
week = {"5-A": ["Maths", "Hindi", "English", "Science", None], "5-B": ["Hindi", "Maths", "Science", "English", None],
        "6-A": ["English", "Science", "Hindi", "Maths", None], "6-B": ["Science", "English", None, "Hindi", "Maths"], "7-A": [None, None, None, None, "Science"]}
for sec, row in week.items():
    v = call("GET", f"/timetable/sections/{classes[sec]}", admin)["version"]
    lessons = [{"weekday": d, "period_id": p[i], "subject_id": S[k], "user_id": who[sec][1][k], "room": "Lab 2" if k == "Science" else None}
               for d in range(1, 8) for i, k in enumerate(row) if k]
    c = call("PUT", f"/timetable/sections/{classes[sec]}", admin, {"version": v, "lessons": lessons})["clashes"]
    if c: print("clash", sec, c)

# Ravi is on leave today, and Kavita takes his last lesson
kind = call("GET", "/leave-types", admin)[0]["id"]
leave = call("POST", "/me/leaves", ravi_t, {"type_id": kind, "from_date": today, "to_date": today, "half": None, "reason": "Family"})["id"]
seen = call("GET", f"/staff-leaves/{leave}", admin)["version"]
call("PUT", f"/staff-leaves/{leave}/decision", admin, {"approve": True, "note": None, "seen": seen})
call("PUT", "/substitutes", admin, {"on": today, "section_id": classes["6-B"], "period_id": p[4], "user_id": me})

def marks(token, sec, absent):
    page = call("GET", f"/attendance/sections/{classes[sec]}?on={today}", token)
    ids = [s["id"] for s in page["students"]]
    call("POST", "/attendance", token, {"client_id": str(uuid.uuid4()), "section_id": classes[sec], "on": today, "based_on": None,
        "marked_at": datetime.now(timezone.utc).isoformat(), "marks": [{"id": x, "mark": "ABSENT" if i in absent else "PRESENT"} for i, x in enumerate(ids)]})
    return ids
marks(meena_t, "6-A", [1]); marks(arun_t, "6-B", [])

def work(token, sec, subject, title, body=None, due=1):
    return call("POST", "/homework", token, {"sections": [classes[sec]], "subject_id": S[subject], "title": title, "body": body,
        "due_on": (now.date() + timedelta(days=due)).isoformat(), "tell": False})["ids"][0]
one = work(kavita, "5-A", "Maths", "Exercise 7.2, questions 1 to 8", "Write the steps, not only the answer.")
kids = [s["id"] for s in call("GET", f"/homework/{one}", kavita)["students"]]
call("PUT", f"/homework/{one}/checks", kavita, {"students": [{"id": x, "status": "CHECKED"} for x in kids[:4]]})
work(kavita, "5-B", "Maths", "Tables from 12 to 15"); work(meena_t, "5-A", "English", "Read chapter 6", due=2)
call("POST", "/calendar", admin, {"title": "Trip to the science museum", "title_hi": "विज्ञान संग्रहालय की सैर", "kind": "EVENT", "from_date": (now.date() + timedelta(days=5)).isoformat(),
    "to_date": (now.date() + timedelta(days=5)).isoformat(), "classes": [next(c["id"] for c in call("GET", "/classes", admin) if c["name"] == "5")], "tell": False})
call("POST", "/notifications", admin, {"title": "Please bring a water bottle", "body": "The water cooler near class 5-A is being repaired this week.", "audience": {"to": "SECTION", "section_id": classes["5-A"]}})
page = call("GET", "/me/classes", kavita)
print("READY", json.dumps({"5-A": classes["5-A"], "ravi": ravi_n, "cards": len(page["classes"]), "all": len(call("GET", "/me/classes", admin)["classes"])}))
