# Central Team Manager

https://gemseducationindia.github.io/team-manager/

The central team's manager switches each central desk agent on or off for new enquiries. One switch changes both
the CRM round robin (Assignment Rule "Central admissions desk" on gemseducation.m.frappe.cloud) and the agent's Exotel phone
(Primary Device available or not).

- **No keys in the browser.** A switch starts the "Central Team Manager" Actions run (.github/workflows/team.yml → team.py)
  with a GitHub token that can only start runs. The run uses the CRM_TOKEN, EXOTEL_API_KEY and EXOTEL_API_TOKEN secrets of
  this repo and publishes the live state to the team-status branch (status.json, with a change log), which the page reads.
  A change takes about 30 seconds.
- **Logins** are the Productivity & Business Dashboard's (gemseducationindia/gems-team-productivity, logins.json). Admins can
  open the portal, plus logins made in the dashboard's Users tab as "Central Team Manager". Both sites are on
  gemseducationindia.github.io, so signing in on one signs in on the other.
- **The portal's token** (fine-grained, this repo only, Actions read and write) is pasted once by an admin in the page's Manager
  access panel. It is stored RSA-sealed to each manager and admin login in the dashboard's logins.json; a manager added later
  gets it the next time an admin opens the portal.
- If the last agent is switched off, the CRM rule is switched off (the CRM needs at least one user on it); switching anyone on
  turns it back on with just the agents who are on.

Run by hand: `python team.py status`, `python team.py set name@gemsedu.in off` (needs the same env vars).

## Who is on the team (private)

This repo is public, so it names nobody. Names, emails, phones and Exotel ids are in the **`TEAM_JSON` secret** (shape at the top of
`staff.py`). To add, change or remove someone, edit your own copy of that JSON, paste the whole of it into the secret (Settings →
Secrets and variables → Actions), then stop the running Auto dialler run so the next one reads it. `team.json` only holds the settings.

In run names, status files and logs a person is an id (`staff.py person_of`). What the pages show is sealed: the dialler status to
admins (`all`), managers (`desk`) and each counsellor (`own`), the round robin status to admins and managers. Run logs are public:
print only through `staff.scrub`.

## User Insights tab

The page has two tabs: **User Management** (the switches above) and **User Insights**, which shows how each central counsellor
works: start and finish times, time on the system and breaks, calling, whether visits are booked after a proper conversation
(2 min+ connected call before the booking) and whether parents turn up, call audit scores with the best and worst calls,
CRM hygiene (intent, status, notes, untouched leads, no next step, stale visits, overdue tasks), speed to new enquiries and
the enquiry funnel. Every number is explained in insights.py.

- `refresh_insights.sh` builds insights.json (insights.py: live CRM + the call audit scores in gems-call-audit-data), encrypts it
  for the admin and Central Team Manager logins (publish_insights.py, same format as the dashboard) and force-pushes it to the
  `team-insights` branch. The page reads `i-<login>.enc` from there with raw.githubusercontent.com and opens it with the
  signed-in login's key. Nothing readable is public.
- Refresh: a Claude scheduled task runs `bash refresh_insights.sh` hourly, 9 am to 9 pm IST, Mon to Sat, with this repo and
  gems-call-audit-data attached and FRAPPE_API_KEY / FRAPPE_API_SECRET in its environment.

## Auto dialler tab

Each central counsellor has her own dialler with two lists of the leads she owns (open, not converted): **Last call not
answered** (last_call_outcome "Did not pick up") and **Never connected**. Managers and admins see all three; a **Central
counsellor** login (made on the hub) sees only her own dialler, with Start / Pause and the outcome buttons.

- **Engine**: `.github/workflows/dialler.yml` → `dialler.py run`. Starts at 8:00 am IST Mon to Sat and whenever someone presses
  Start; stays up 8 am to 7 pm Mon to Sat so the lists refresh every 20 minutes (and on every Start), dials only 9 am to 7 pm.
- **One call at a time, paced by the counsellor**: Exotel connect calls her phone first and dials the parent only when she
  answers, from her own ExoPhone (`caller_id`). Before each dial it checks she is not on any Exotel call (inbound or
  outbound) and has had a 45 second break since her last call. Two unanswered calls on her side pause her dialler.
- **Limits per number** (team.json `dialler`): 2 dials a day, 3 hours apart; after 6 unanswered tries in a row the number rests.
  Siblings and duplicates sharing a number are dialled once.
- **CRM**: every call where the parent was dialled becomes a CRM Call Log linked to the lead (not answered: "Did not pick up").
  When the parent answered, the counsellor picks the outcome on the page (the next call waits up to 2 minutes).
- **Commands** (Start, Pause, outcome) are "Auto dialler command" runs (`dialler-cmd.yml`); the command is in the run name and
  the engine reads it within about 8 seconds. The engine's status is on the `dialler-status`
  branch, sealed as described above.
- Every switch starts off. Read-only check of today's lists: `python dialler.py lists`. Test without calls: `DRY=1 python dialler.py run`.

### Lead card, call logging and the lead tab

- **Lead card**: when a number is dialled, the engine reads the lead from the CRM (parent, student, campus, grade, curriculum,
  status, intent, last call, calls, visit, next contact, present school, last two notes) and puts it in status.json encrypted:
  one AES key wrapped with the public key of each login allowed to see it (her own counsellor login, managers, admins). The page
  opens it with the signed-in login's key. Nothing readable about a parent is published.
- **Log this call**: outcome, Hot/Warm/Cold, next contact date, notes and an optional task. The page encrypts the form to the
  dialler's log key (ECDH P-256 derived from CRM_TOKEN, public half in status.json `logkey`) and starts dialler-cmd.yml with
  cmd `log`; its save job (`dialler.py save`) writes the call log outcome + intent, the note (linked to the call log), the lead's
  intent + next contact date, and a CRM Task assigned to the counsellor. A form saved during the call waits for the call log.
  The engine moves on to the next number as soon as the call is logged. No emails go to parents.
- **Lead tabs** (counsellor logins): each new lead dialled opens in a new CRM tab by itself; earlier lead tabs stay open so she
  can finish them. Chrome needs pop-ups allowed for gemseducationindia.github.io once; the page says how if it is blocked.
  Untick "Open each new lead in a new tab" to stop it.
