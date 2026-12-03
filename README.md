# Central Team Manager

https://gemseducationindia.github.io/team-manager/

The central team's manager switches each central desk agent (team.json) on or off for new enquiries. One switch changes both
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

Run by hand: `python team.py status`, `python team.py set ritu.sharma@gemsedu.in off` (needs the same env vars).
Adding an agent: add their CRM email and Exotel user id to team.json.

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
