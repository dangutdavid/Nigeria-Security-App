import type { Role } from "./auth";

/**
 * E-learning courses, one per group of users. Each course is a few short
 * lessons followed by a quiz; a pass issues a certificate. The answers stay on
 * the server: the app receives the questions only, and the server marks them.
 *
 * Content follows the user guide (docs/user-guide). When a screen changes,
 * update the lesson and the questions that describe it.
 */
export interface TrainingLesson {
  title: string;
  points: string[];
}

export interface TrainingQuestion {
  id: string;
  text: string;
  options: string[];
  /** Index into options. Never sent to the app. */
  answer: number;
  /** Shown after the quiz is marked. */
  explain: string;
}

export interface TrainingCourse {
  id: string;
  title: string;
  /** Who the course is for, in plain words. */
  audience: string;
  summary: string;
  minutes: number;
  /** "public" means anyone, signed in or not. */
  roles: readonly Role[] | "public";
  /** When set, only staff of these agencies take it as part of their role. */
  agencies?: readonly string[];
  lessons: TrainingLesson[];
  questions: TrainingQuestion[];
}

/** Share of correct answers needed for a certificate. */
export const PASS_MARK = 0.8;

const FIELD_ROLES = ["officer", "supervisor", "commander"] as const satisfies readonly Role[];
const STAFF_ROLES = ["officer", "supervisor", "commander", "admin", "super_admin"] as const satisfies readonly Role[];
const ADMIN_ROLES = ["admin", "super_admin"] as const satisfies readonly Role[];

const q = (id: string, text: string, options: string[], answer: number, explain: string): TrainingQuestion => ({
  id,
  text,
  options,
  answer,
  explain,
});

export const TRAINING_COURSES: readonly TrainingCourse[] = [
  {
    id: "citizen",
    title: "Reporting Safely as a Citizen",
    audience: "Members of the public",
    summary: "How to report an incident or a stolen vehicle, get help in an emergency and follow your report, without an account.",
    minutes: 10,
    roles: "public",
    lessons: [
      {
        title: "In an emergency, call first",
        points: [
          "If someone's life is in danger, call 112, the national emergency line, before anything else.",
          "199 is the police control room and 122 is the FRSC road crash line. Emergency Help on the home screen has a Call button for each.",
          "If you cannot speak safely, Emergency Help can send an emergency alert with your GPS position to the police. Use it only in a real emergency.",
        ],
      },
      {
        title: "Report an incident",
        points: [
          "Tap Report Incident, choose the group (for example Road & Traffic), then the exact type.",
          "Describe what happened and where. The round button beside Location fills in your GPS position. A photo helps, but is optional.",
          "Choose how urgent it is and check which agency will receive it, then tap Submit Incident Report.",
          "You do not need an account and you do not have to give your name.",
        ],
      },
      {
        title: "Keep and share your reference",
        points: [
          "After sending, the app shows a reference number such as CIR-FRS-2026-9Z4EGG5R. Write it down or take a screenshot.",
          "Share Reference sends the reference and a link to its progress to someone you trust.",
          "With no signal, the report is kept on the phone and sent by itself when the connection returns. It has no reference until then.",
        ],
      },
      {
        title: "Follow your report",
        points: [
          "Track Report shows the current status and a history of each step with its date.",
          "Statuses move Received, Being reviewed, Team assigned, In progress, Resolved, Closed. 'Could not be actioned' means the agency could not act on it, for example because it was a duplicate.",
          "Officers' names and their notes are never shown to the public.",
          "Your data on the report lets you download a copy or ask for your details to be deleted.",
        ],
      },
      {
        title: "Stolen vehicles",
        points: [
          "Report Stolen Vehicle takes the plate, the vehicle, where and how it was taken, and optional contact details.",
          "Stolen Vehicle Alerts lists the vehicles the police have confirmed. The alert reaches 3 km at once and widens up to 30 km after 6 hours.",
          "If you see a listed vehicle, do not approach it. Open the alert and tap Report Sighting to tell the police where and when.",
        ],
      },
    ],
    questions: [
      q("c1", "Someone is badly injured at a crash. What should you do first?", ["Send a report in the app", "Call 112", "Share the location on social media", "Wait for FRSC to arrive"], 1, "When a life is in danger, call 112 first. Report in the app afterwards."),
      q("c2", "Do you need an account to report an incident?", ["Yes, always", "Only for road crashes", "No, and you do not have to give your name", "Only if you add a photo"], 2, "Anyone can report from the home screen, without signing in or giving a name."),
      q("c3", "What do you need to check the progress of a report?", ["Your phone number", "The officer's badge number", "The report's reference number", "Nothing; progress is sent by SMS"], 2, "Track Report finds a report by its reference number, so keep it."),
      q("c4", "You have no signal when you submit. What happens?", ["The report is lost", "The report is kept on the phone and sent when the connection returns", "The app calls 112 for you", "The report goes to the wrong agency"], 1, "The app keeps the report and sends it by itself once it is connected again."),
      q("c5", "Track Report says 'Could not be actioned'. What does it mean?", ["The report was deleted", "The agency looked at it but could not act on it, for example because it was reported twice", "The report is still being reviewed", "An officer will call you"], 1, "It means the agency reviewed the report but could not act on it."),
      q("c6", "Who can see the notes officers write on your report?", ["Anyone with the reference", "Only you", "Only agency staff", "Everybody on Stolen Vehicle Alerts"], 2, "Staff notes are for the agencies only. The public view shows the status and the steps, never notes or names."),
      q("c7", "You see a vehicle listed in Stolen Vehicle Alerts. What should you do?", ["Stop the driver yourself", "Do not approach it; tap Report Sighting and say where and when", "Post the plate online", "Nothing"], 1, "Never approach the vehicle. Report Sighting tells the police where and when you saw it."),
      q("c8", "When should you use the emergency alert in Emergency Help?", ["To test the app", "When you need help now but cannot speak safely", "To report a pothole", "To ask a question"], 1, "The alert is for real emergencies when calling is not safe. If you can speak, calling 112 is faster."),
      q("c9", "How can you get a copy of your report or ask for your details to be removed?", ["Call the police", "Use Your data on the report in Track Report", "Send a new report", "It is not possible"], 1, "Your data on the report offers Download my data and Request deletion."),
      q("c10", "What does Share Reference do?", ["Publishes your report online", "Sends the reference and a progress link to someone you choose", "Changes the agency", "Deletes the report"], 1, "It opens your phone's share options with the reference and a Track Report link."),
    ],
  },
  {
    id: "staff-essentials",
    title: "Staff Essentials: Account Security and Data Protection",
    audience: "All agency staff and administrators",
    summary: "Signing in safely, protecting your account, and handling citizens' information correctly.",
    minutes: 12,
    roles: STAFF_ROLES,
    lessons: [
      {
        title: "Signing in",
        points: [
          "Choose your agency on the home screen, tap Officer Sign In, then enter your badge number and PIN.",
          "After several wrong PINs the account is locked for a while. Wait, or ask an administrator to reset the PIN.",
          "The app signs you out after a period of inactivity. Saved work is kept.",
          "Sign out from the Profile tab at the end of your shift or before handing the phone to someone else.",
        ],
      },
      {
        title: "Your PIN and two-step verification",
        points: [
          "A PIN has 6 to 12 digits and must not be a simple pattern such as 111111 or 123456. Change a temporary PIN at first sign-in.",
          "Never share your PIN, not even with a colleague or supervisor. Everything done with your account is recorded under your name.",
          "Turn on two-step verification on the Profile tab. An authenticator app works without mobile signal; SMS is the alternative.",
          "Keep your recovery codes somewhere safe: they let you in if you lose your phone.",
        ],
      },
      {
        title: "Citizens' information",
        points: [
          "Citizen reports may hold names, phone numbers, locations and photos. Use them only for the work the report needs.",
          "Staff notes and rejection reasons are for staff only. The citizen sees the status and the steps, never notes or officer names.",
          "Do not screenshot, forward or post reports or photos outside the app.",
          "Photos open through a secure link that works for a short time. If one does not load, open the report again.",
        ],
      },
      {
        title: "Accountability",
        points: [
          "Sign-ins, failed sign-ins, report changes, evidence downloads and admin actions are kept in an audit log that cannot be edited or deleted.",
          "A citizen can complain about an officer's conduct. Complaints go to the platform's oversight desk, not to the officer's agency.",
          "A citizen can ask for a copy of their report or for their details to be erased. Administrators handle these requests within one month.",
        ],
      },
    ],
    questions: [
      q("s1", "A colleague asks for your PIN to finish a report for you. What do you do?", ["Give it; it is a colleague", "Refuse: your PIN is yours alone and everything done with it is recorded under your name", "Give it but change it later", "Write it on the phone"], 1, "Never share your PIN. Actions are recorded against your account."),
      q("s2", "Which of these PINs is allowed?", ["1234", "111111", "123456", "804172"], 3, "PINs have 6 to 12 digits and cannot be a simple pattern."),
      q("s3", "Why is an authenticator app recommended over SMS for two-step verification?", ["It is faster to type", "It works without mobile signal", "It needs no phone", "It turns off the PIN"], 1, "Authenticator codes are made on the phone, so no signal is needed."),
      q("s4", "You lost the phone with your authenticator app. How do you sign in?", ["You cannot sign in again", "Use one of your recovery codes, or ask an administrator to reset two-step verification", "Use a colleague's account", "Create a new account"], 1, "Recovery codes, or an administrator reset, restore access."),
      q("s5", "Who can read a staff note on a citizen report?", ["The citizen who sent it", "Anyone with the reference", "Agency staff only", "Everyone on the map"], 2, "Staff notes never reach the citizen or the public."),
      q("s6", "May you forward a citizen's photo from a report to a WhatsApp group?", ["Yes, if it helps", "No: use citizens' information only inside the app for the work the report needs", "Yes, after blurring faces", "Only at night"], 1, "Citizens' information stays in the app and is used only for the report."),
      q("s7", "What happens to the audit log of sign-ins and changes?", ["Officers can delete their own entries", "Supervisors edit it weekly", "It cannot be edited or deleted", "It is cleared every day"], 2, "Audit records are permanent so actions can be checked later."),
      q("s8", "You finish your shift and hand the phone to the next officer. What should you do?", ["Leave it signed in", "Sign out from the Profile tab", "Switch it off only", "Tell them your PIN"], 1, "Sign out so the next person works under their own account."),
      q("s9", "Where does a citizen's complaint about an officer go?", ["To the officer", "To the officer's station only", "To the platform's oversight desk run by administrators", "It is published"], 2, "Complaints go to the oversight desk; the agency named cannot see them unless an administrator hands one over."),
      q("s10", "The app signed you out while you were idle. What happened to your saved work?", ["It is lost", "It is kept; sign in again to continue", "It was sent to your supervisor", "It was deleted for security"], 1, "Signing out for inactivity keeps saved work."),
    ],
  },
  {
    id: "frsc-field",
    title: "FRSC Field Operations",
    audience: "FRSC officers, supervisors and commanders",
    summary: "Duty sessions, citizen reports, crash reports, case records and vehicle lookup for the Federal Road Safety Corps.",
    minutes: 15,
    roles: FIELD_ROLES,
    agencies: ["frsc"],
    lessons: [
      {
        title: "Your dashboard and duty session",
        points: [
          "The dashboard shows open and critical cases, citizen reports waiting for FRSC, and quick actions: View cases, Add incident, Patrol Log and Vehicle Lookup.",
          "Tap Start duty, pick your route and start the session at the beginning of every patrol.",
          "Use Log Entry for each vehicle check, checkpoint, incident or note. End Duty asks for the total distance and notes.",
        ],
      },
      {
        title: "Citizen reports",
        points: [
          "Citizen reports are listed first on the Cases tab. Read the report, then move it forward: Mark Triaged, Mark Assigned, Mark In Progress, Mark Resolved, Mark Closed.",
          "Each step asks you to confirm, because the citizen sees it in Track Report. Status only moves forward.",
          "Add Note records what you found for staff only. Reject Report turns down a report that cannot be actioned, with a reason kept for staff.",
          "If the report belongs to another agency, do not reject it: ask an administrator to reassign it.",
        ],
      },
      {
        title: "Crash and road incident reports",
        points: [
          "Tap Add incident (or the round + button). Step 1: type and severity, the highest level of injury.",
          "Step 2: location. Use My Location, or the state and LGA plus the road or landmark.",
          "Step 3: every vehicle, every person with their condition, and the likely causes. Step 4: photos and notes, then Submit Report.",
          "Save Draft keeps an unfinished report. Without signal, the report is kept on the phone until it can sync.",
        ],
      },
      {
        title: "Working a case",
        points: [
          "Open the case to navigate to the scene, add or correct vehicles and persons, attach evidence and add notes.",
          "Always tap Save after editing; Cancel discards changes. Every change is listed in the timeline with the officer's name and time.",
          "When the response is complete, tap Assign for Review so a supervisor can check and close the case.",
        ],
      },
      {
        title: "Vehicle lookup",
        points: [
          "Enter the full plate including the state code and tap Search Database.",
          "Read the alerts first: a red Stolen Vehicle Alert means the plate is reported stolen. Do not release the vehicle; follow your command's procedure.",
          "The national registration database is not connected yet. A plate it does not know shows No Record Found, with any stolen-vehicle report above it.",
        ],
      },
    ],
    questions: [
      q("f1", "When should you start a duty session?", ["At the end of the week", "At the start of every patrol", "Only when there is a crash", "Never; it starts by itself"], 1, "Start duty at the beginning of each patrol and log entries as you go."),
      q("f2", "What is the correct order for a citizen report?", ["Closed, Resolved, Triaged", "Triaged, Assigned, In Progress, Resolved, Closed", "Assigned, Triaged, Closed", "In Progress, Triaged, Closed"], 1, "Citizen reports move forward one stage at a time in that order."),
      q("f3", "Why does each Mark button ask you to confirm?", ["To slow you down", "Because the citizen sees each change in Track Report", "Because it deletes the report", "Because it calls the citizen"], 1, "Status changes are visible to the citizen, so they are confirmed first."),
      q("f4", "A citizen report is real but is a police matter. What do you do?", ["Reject it", "Close it", "Ask an administrator to reassign it", "Ignore it"], 2, "Reassignment moves it to the right agency; rejecting would tell the citizen it cannot be actioned."),
      q("f5", "On a crash report, what does severity mean?", ["The number of vehicles", "The highest level of injury", "The cost of damage", "The time of day"], 1, "Severity is the highest level of injury in the crash."),
      q("f6", "You must leave a crash report unfinished. What should you use?", ["Cancel", "Save Draft", "Reject Report", "Sign Out"], 1, "Save Draft keeps the unfinished report for later."),
      q("f7", "You edited a person's details on a case. What must you do?", ["Nothing; it saves itself", "Tap Save", "Tap Cancel", "Sign out"], 1, "Always tap Save after editing; Cancel discards changes."),
      q("f8", "Vehicle Lookup shows a red Stolen Vehicle Alert. What do you do?", ["Release the vehicle", "Do not release it; follow your command's procedure", "Ignore it if the papers look fine", "Delete the alert"], 1, "A stolen-vehicle alert means the vehicle must not be released."),
      q("f9", "Vehicle Lookup shows No Record Found. What does it mean today?", ["The vehicle is stolen", "The plate is not in the connected records; the national database is not connected yet", "The vehicle is roadworthy", "The app is broken"], 1, "No Record Found means the plate is not in the records the app can reach."),
      q("f10", "Who sees a note you add to a citizen report?", ["The citizen", "Staff only", "The public map", "Nobody"], 1, "Notes are for staff only."),
    ],
  },
  {
    id: "npf-field",
    title: "Police Field Operations",
    audience: "Nigeria Police Force officers, supervisors and commanders",
    summary: "Citizen reports, crime case files, stolen vehicle alerts and vehicle checks for the Nigeria Police Force.",
    minutes: 15,
    roles: FIELD_ROLES,
    agencies: ["police"],
    lessons: [
      {
        title: "Your dashboard",
        points: [
          "Choose NPF, Nigeria Police Force on the home screen and sign in with your badge number and PIN.",
          "The dashboard counts open, active and arrested cases and stolen vehicles. Review opens citizen reports waiting for the police.",
          "Quick actions: New Crime Report, Vehicle Check and Stolen Vehicles.",
        ],
      },
      {
        title: "Citizen reports and emergency alerts",
        points: [
          "Citizen reports are listed first on the Cases tab. Move each one forward with Mark Triaged, Assigned, In Progress, Resolved and Closed, confirming each step.",
          "Emergency alerts from the public arrive as Critical reports with the phone's position. Treat them first.",
          "Add Note records what you found for staff only. Reject Report needs a reason, which stays with staff; only an administrator can reopen it.",
        ],
      },
      {
        title: "Crime case files",
        points: [
          "On the Cases tab tap +, then choose the crime type and severity, give a short title and the location, state and LGA.",
          "Add a vehicle plate if one is involved and write the full account, then Submit Report. The case opens with status Open.",
          "Update Status moves the case on, for example to Investigating, Arrested, then Closed. Each note is stamped with the time and your name.",
        ],
      },
      {
        title: "Stolen vehicle alerts",
        points: [
          "Cards marked Citizen Report are thefts reported through the app. The public cannot see them until the police tap Confirm.",
          "Mark Recovered when the vehicle is found; False Alarm if the report was a mistake. Both stop the public alert.",
          "Officers of every agency see a stolen vehicle in plate checks at once. Only the police and administrators see who reported it.",
          "A citizen's sighting arrives as an urgent Vehicle Theft report naming the plate.",
        ],
      },
      {
        title: "Vehicle checks",
        points: [
          "On the Vehicles tab, type the plate and search.",
          "A Stolen Vehicle Alert means the plate is currently reported stolen; below it are where and when it was taken and the reporter.",
        ],
      },
    ],
    questions: [
      q("p1", "An emergency alert from a citizen arrives. How does it appear?", ["As a Low report", "As a Critical report with the phone's position", "As an email", "On the public map"], 1, "Emergency alerts arrive as Critical reports with the position, at the top of citizen reports."),
      q("p2", "When can the public see a stolen vehicle reported by a citizen?", ["At once", "After the police tap Confirm", "Never", "After 30 days"], 1, "A citizen's report stays hidden from the public until the police confirm it."),
      q("p3", "A reported vehicle has been found. What do you tap?", ["False Alarm", "Mark Recovered", "Confirm", "Delete"], 1, "Mark Recovered closes the alert; the vehicle stops alerting the public."),
      q("p4", "Who can see the name of the person who reported a stolen vehicle?", ["Everyone", "Officers of every agency", "Only the police and administrators", "Only the reporter's family"], 2, "Reporter details are limited to the police and administrators."),
      q("p5", "What status does a new crime case file start with?", ["Closed", "Arrested", "Open", "Rejected"], 2, "New case files start as Open."),
      q("p6", "Who can reopen a rejected citizen report?", ["Any officer", "The citizen", "Only an administrator", "Nobody"], 2, "Only an administrator can reopen a rejected report."),
      q("p7", "Does the citizen see your rejection reason?", ["Yes, word for word", "No, it stays with staff; the citizen sees 'could not be actioned'", "Only if they call", "Only on the map"], 1, "The reason is a staff note. The citizen sees only that it could not be actioned."),
      q("p8", "A citizen reports a sighting of a stolen vehicle. How does it reach you?", ["As a social media post", "As an urgent Vehicle Theft citizen report naming the plate", "It does not reach the police", "As an SMS to the commander"], 1, "Report Sighting sends an urgent Vehicle Theft report with the plate filled in."),
      q("p9", "Where do you check a plate during a stop?", ["On the Vehicles tab", "In Track Report", "In the Audit Log", "In Renewal Reminders"], 0, "The Vehicles tab checks a plate against crime records and the stolen register."),
      q("p10", "What does each note on a case file carry?", ["Nothing", "The date, time and your name", "The citizen's phone number", "The GPS position of your phone"], 1, "Notes are stamped with the date, time and the officer's name."),
    ],
  },
  {
    id: "supervisor",
    title: "Supervising Cases and Teams",
    audience: "Supervisors and commanders",
    summary: "Assigning cases, reviewing and closing records, referrals between agencies, and keeping the team's training up to date.",
    minutes: 12,
    roles: ["supervisor", "commander"],
    lessons: [
      {
        title: "Assigning cases",
        points: [
          "The Action required card on the dashboard counts unassigned cases. Tap Review, or Case Assignment on your profile.",
          "In the case, open Assignment and tap Assign to officer, then choose an active officer of your agency.",
          "The officer sees the case under Assigned to me and gets an alert. Reassign case changes it later; every change is in the timeline.",
        ],
      },
      {
        title: "Reviewing and closing",
        points: [
          "A case moves Submitted, Assigned, Under Review, Closed.",
          "Begin Review when an officer sends a case for review. Close Case only when the record is complete and correct.",
          "Quick Close closes a simple case in one step after you confirm. Use it only when no review is needed.",
        ],
      },
      {
        title: "Referrals between agencies",
        points: [
          "Refer to another agency when another agency must act, for example the police for a driver who fled a crash.",
          "Choose the agency, explain what you need and tap Send referral. Follow it in Referrals, under Sent: Pending, Acknowledged or Actioned.",
          "For a referral you receive: read it, Acknowledge it, and Mark As Actioned when your agency has done what was asked.",
        ],
      },
      {
        title: "Records and your team",
        points: [
          "Supervisors may delete any of the agency's records; officers may delete only records they filed themselves. Deleting is for mistakes, not to hide information.",
          "Training Records lists the certificates your agency's staff have earned. Check that every officer has passed Staff Essentials and their agency course.",
          "Commanders can also change the agency's colours and logo in Customise Agency.",
        ],
      },
    ],
    questions: [
      q("v1", "Where do you see how many cases have no owner?", ["The Action required card on the dashboard", "The public home screen", "Track Report", "Renewal Reminders"], 0, "The Action required card shows unassigned cases; Review opens them."),
      q("v2", "What is the order of a case through review?", ["Submitted, Assigned, Under Review, Closed", "Closed, Submitted, Assigned", "Under Review, Submitted, Closed", "Assigned, Closed, Under Review"], 0, "Cases move Submitted, Assigned, Under Review, Closed."),
      q("v3", "When should you use Quick Close?", ["For every case", "For a simple case that needs no review", "To hide a mistake", "When the officer is on leave"], 1, "Quick Close is for simple cases that need no review."),
      q("v4", "A driver fled a crash and the police must act. What do you do?", ["Close the case", "Refer it to the police with a note saying what you need", "Reject it", "Assign it to yourself"], 1, "A referral shares the case with the agency that must act."),
      q("v5", "You receive a referral. What do you tap once your agency has seen it?", ["Acknowledge", "Reject", "Delete", "Quick Close"], 0, "Acknowledge tells the sending agency you have seen it. Mark As Actioned when the work is done."),
      q("v6", "Who can assign a case to an officer?", ["Any citizen", "Supervisors and commanders", "Only the officer", "Only administrators"], 1, "Assigning is a supervisor and commander task."),
      q("v7", "Why is a record deleted?", ["To hide information", "To correct a mistake", "To reduce the case count", "At the end of every month"], 1, "Deleting is for records filed in error, never to hide information."),
      q("v8", "Where do you check which of your officers have passed their training?", ["Training Records", "Audit Log", "Vehicle Lookup", "Stolen Vehicle Alerts"], 0, "Training Records lists the certificates your agency's staff hold."),
      q("v9", "Where can you follow a referral you sent?", ["Referrals, Sent tab", "Track Report", "Analytics", "Notifications only"], 0, "The Sent tab shows each referral as Pending, Acknowledged or Actioned."),
      q("v10", "Which role can change the agency's colours and logo?", ["Officers", "Supervisors", "Commanders", "Citizens"], 2, "Customise Agency is for commanders."),
    ],
  },
  {
    id: "admin",
    title: "Administering the Platform",
    audience: "Administrators and super administrators",
    summary: "Cross-agency oversight, reassignment, complaints about officers, citizens' data requests, agencies, users and the audit log.",
    minutes: 15,
    roles: ADMIN_ROLES,
    lessons: [
      {
        title: "Oversight across agencies",
        points: [
          "Administrators see every agency's citizen reports. All Incidents lists them; filter by agency, status or emergency level.",
          "Reassign Agency moves a report to the agency that should handle it. Add an admin note to explain the change.",
          "Only administrators can reopen a rejected report.",
        ],
      },
      {
        title: "Complaints about officers",
        points: [
          "Complaints arrive under the Officer Complaints filter. Only administrators can see them.",
          "Record what you did as admin notes and move the status forward; the citizen follows it in Track Report.",
          "Handing a complaint to an agency lets its officers read it, including any phone number given. Do it only when that agency's command must act.",
        ],
      },
      {
        title: "Citizens' data requests",
        points: [
          "Erase Citizen Data lists waiting requests with the date to answer by. Answer within one month.",
          "Erasing removes the description, location, plate, photos, staff names and notes, and the link to the citizen's phone. The report stays without personal details.",
          "Erasing cannot be undone. If the law requires the data to be kept, for example during an investigation, do not erase it: tell the data protection officer.",
        ],
      },
      {
        title: "Agencies and users",
        points: [
          "FRSC and the Police start switched on; other agencies are switched off until activated. Staff of a switched-off agency cannot sign in.",
          "Add users with name, badge number, phone, sector, station, role and a PIN. Ask them to change the PIN at first sign-in.",
          "Suspend blocks sign-in at once without deleting history. Reset PINs and two-step verification only after confirming who is asking.",
        ],
      },
      {
        title: "Audit log and training",
        points: [
          "The audit log records sign-ins, failed sign-ins, report changes, evidence downloads and admin actions. It cannot be edited or deleted.",
          "Review warnings regularly, especially repeated failed sign-ins and account lockouts.",
          "Training Records shows every certificate on the platform. Each certificate code can be checked on the certificate verification page.",
        ],
      },
    ],
    questions: [
      q("a1", "A road crash report went to the police by mistake. What do you do?", ["Reject it", "Reassign it to FRSC with an admin note", "Delete it", "Ask the citizen to report again"], 1, "Reassign Agency moves it to the right agency; the note explains why."),
      q("a2", "Who can see complaints about officers?", ["The officer", "The officer's agency", "Only administrators, unless one hands a complaint to an agency", "The public"], 2, "Complaints are for the oversight desk run by administrators."),
      q("a3", "How long do you have to answer a citizen's data request?", ["One week", "One month", "One year", "No limit"], 1, "Data requests are answered within one month."),
      q("a4", "A citizen asks for erasure, but the report is part of an open investigation. What do you do?", ["Erase it at once", "Do not erase it; tell the data protection officer", "Delete the whole report", "Ignore the request"], 1, "When the law requires the data to be kept, the data protection officer decides."),
      q("a5", "What remains after you erase a report's personal data?", ["Nothing", "The report without personal details, so statistics stay correct", "Only the photos", "The citizen's phone number"], 1, "The report stays, stripped of personal details."),
      q("a6", "An officer must be stopped from signing in today, but their history kept. What do you do?", ["Delete the account", "Suspend the account", "Change their badge number", "Switch off the agency"], 1, "Suspend blocks sign-in at once and keeps the history."),
      q("a7", "Someone phones asking for a PIN reset for an officer. What first?", ["Reset it at once", "Confirm who is asking before resetting", "Read out the old PIN", "Suspend the agency"], 1, "Resets are only done after confirming the person's identity."),
      q("a8", "What happens to staff of an agency that is switched off?", ["Nothing", "They cannot sign in", "They become administrators", "Their records are deleted"], 1, "A switched-off agency's staff cannot sign in and its citizen reports go to FRSC or the Police."),
      q("a9", "Can an audit record be edited?", ["Yes, by super administrators", "Yes, within 24 hours", "No, audit records cannot be edited or deleted", "Only for failed sign-ins"], 2, "The audit log is permanent."),
      q("a10", "How can someone check that a training certificate is genuine?", ["Call the platform", "Open the certificate verification page with its code", "Look at the logo", "It cannot be checked"], 1, "Every certificate has a code that the verification page looks up."),
    ],
  },
];

export function findCourse(id: string): TrainingCourse | undefined {
  return TRAINING_COURSES.find((course) => course.id === id);
}

/** May this caller take the course at all (admins may take every course). */
export function canTakeCourse(course: TrainingCourse, caller: { role: Role; agency: string } | undefined): boolean {
  if (course.roles === "public") return true;
  if (!caller) return false;
  if (caller.role === "admin" || caller.role === "super_admin") return true;
  return isRequiredFor(course, caller);
}

/** Is the course part of this caller's own training. */
export function isRequiredFor(course: TrainingCourse, caller: { role: Role; agency: string } | undefined): boolean {
  if (course.roles === "public") return !caller || caller.role === "citizen";
  if (!caller || !course.roles.includes(caller.role)) return false;
  return !course.agencies || course.agencies.includes(caller.agency.toLowerCase());
}

/** A course as the app receives it: questions without their answers. */
export function publicCourse(course: TrainingCourse) {
  const { questions, roles: _roles, agencies: _agencies, ...rest } = course;
  return {
    ...rest,
    passMark: PASS_MARK,
    questions: questions.map(({ id, text, options }) => ({ id, text, options })),
  };
}

export interface MarkedQuiz {
  score: number;
  total: number;
  passed: boolean;
  results: Array<{ id: string; correct: boolean; answer: number; explain: string }>;
}

export function markQuiz(course: TrainingCourse, answers: readonly number[]): MarkedQuiz {
  const results = course.questions.map((question, index) => ({
    id: question.id,
    correct: answers[index] === question.answer,
    answer: question.answer,
    explain: question.explain,
  }));
  const score = results.filter((result) => result.correct).length;
  const total = course.questions.length;
  return { score, total, passed: score >= Math.ceil(total * PASS_MARK), results };
}
