# Bus stops, who got on, and "the bus is near": the plan

Status: **built** on 31/12/2026 (branch `bus-stops`). The screens on the phone and the panel were not yet seen by you. It is
part of phase 5 in [PLAN.md](PLAN.md) and builds on the live bus (`apps/api/src/bus.rs`). You said yes on 31/12/2026: "dont wait
for my approval after plan pick them", for the plan of wave 3 and its defaults. Module: `BUS_STOPS`, a part of the group Transport,
which works only together with `BUSES`.

## What was decided for you (each can change on your word)

| # | Question | Default |
| --- | --- | --- |
| 1 | Who sets the stops? | The office, with the right "Change buses": on the panel, page Buses, button Stops of a trip. Each stop has a name, a place (picked on the map or typed as latitude and longitude) and a time inside the hours of the trip. The order is the order of the times |
| 2 | Where does a child get on? | At one stop of each trip, or none yet. Changing the children of a trip keeps the stop of those who stay |
| 3 | What does the driver tap? | On the phone, bus page, "Stops and children": each child is a button that goes Not on yet, On the bus, Not coming, and round again. Only on the own trip, after Start and before Stop, inside its hours |
| 4 | Who gets a message? | Only parents who turned on "Tell me when the bus is near" for their child on the bus page. Nobody else, also not the other parent unless they turn it on too |
| 5 | Which messages? | "Bus 4 is near Civil Lines" when the bus is about 1 km from the child's stop, and "Asha got on Bus 4" when the driver taps On the bus. Each once per run and parent (one trip on one day, also when the driver stops and starts again); a parent who turns it on later on the run still hears it. No message for a child marked Not coming, and on the way to school none about the stop once the child is on the bus |
| 6 | What is kept? | Still only the last place of the bus, forgotten at Stop. The check runs on each new place and keeps only that a message went (`bus_alerts_sent`) |

## Without push messages

Firebase is not built yet. The app shows new messages when it is open or the phone starts its message part; on some phones a closed
app shows a message late or not at all (Realme needs "Auto launch"). The switch on the bus page says this.

## Driver's start reminder

The driver's phone schedules a notification at the office's start time in India, on each running day of an assigned active trip.
Tapping it opens that trip on the bus page. The driver still taps Start to share location.

The phone schedules up to 32 starts for the next seven days. It refreshes on opening the app, while the driver is using it, and when
the phone runs the existing background message check. A refresh replaces pending reminders for trips that moved or were cancelled.
After Start or Stop, the phone clears today's reminder and keeps later days. The server skips any trip the driver already started
that day, including a trip that was stopped. Signing out clears the phone's bus reminders.

The driver must allow notifications. A reminder that has already been scheduled can arrive while the phone is offline. Office
changes reach the phone on its next successful refresh. Android may delay delivery according to its alarm and battery settings.

## Who does what

| Who | What they see and do |
| --- | --- |
| School admin (Change buses) | Sets stops, places, times and the stop of each child. Sees who got on while the bus runs |
| Principal, accountant (See buses) | See the stops and who got on |
| Driver | Sees the stops and children of the own trip, taps who got on |
| Parent | Sees the stop of the own children only, and where each is while the bus runs. Turns the messages on or off per child |
| Student | Nothing, as before: others may know a code |

## Data (migration 0032)

- `bus_stops`: there since 0001, now used. `lat`, `lng` became `DOUBLE`, because the server compares them with the bus.
- `bus_students.stop_id`: the stop of the child on that trip, or empty.
- `bus_boardings`: one row per run and child the driver tapped, `ON` or `NOT_COMING`. No row: not on yet.
- `bus_alerts`: a parent asked for the messages about a child. No row: off. A parent who is no longer linked gets nothing.
- `bus_alerts_sent`: run, child and `NEAR` or `ON`, so that each message goes once.

The distance rule is in `apps/api/src/bus_stops.rs` and `packages/shared/src/bus.ts`, with the same tests: about 1 km, on a round earth.

## Not built

- A message when the child gets off, and when the bus reaches school.
- How many minutes away the bus is (needs the speed and a road map).
- A driver whose own child rides the own trip sees no switch for the messages there.
- Changing the hours of a trip does not move its stops. The bus page of the panel then says "Some stops are outside the hours of
  the trip", and no message goes for those stops until their times are changed.

A pending reminder that is already due stays eligible until the tracking window ends, so a delayed Android alarm can still appear. After delivery, synchronization does not schedule the same past start again. An unchanged trip/time keeps its already scheduled alarm and its original language and bus name; changing the wording does not cancel an alarm close to delivery.
