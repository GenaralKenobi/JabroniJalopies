---
title: Jabroni Jalopies Privacy Policy
permalink: /privacy
---

# Jabroni Jalopies Privacy Policy

**Effective date:** January 2, 2027

This policy explains how **Tailgate Labs** ("we") handles information in the **Jabroni Jalopies** app ("the app"), which fleets use to track vehicle checklists, defects, equipment and maintenance.

## Who controls fleet data

The app is used by organizations ("fleets"). A fleet's managers decide:
- who joins the fleet
- which vehicles each person can see
- how long records are kept, within the limits below

If you use the app as a member of a fleet, your fleet's managers can see the information described below. Questions about how your employer or fleet uses that information should go to them.

## What we collect

| Information | Examples | Why |
|---|---|---|
| **Account details** | Email address and a password. The password is stored only as a secure hash by our authentication provider. | To sign you in and to match you to invitations. |
| **Profile in each fleet** | Name, role (such as owner, manager, mechanic or driver) and what they're allowed to do, visible to the fleet. Email address and optional phone number, visible only to you and the fleet's managers. | So fleet members know who did what, and managers can reach them. |
| **Vehicle information** | Make, model, year, VIN, license plate, odometer readings, fluid and tire specifications, vehicle photo | To run the fleet's maintenance. |
| **Inspection records** | Completed checklists: who completed them, when (by the phone's clock and when they reached our servers), results, readings and notes | To record vehicle condition and safety checks. |
| **Defect reports and photos** | Description of a problem, who reported it, when, and optional photos | So problems get seen and repaired. |
| **Truck contents** | What each truck carries and where it's kept, with who last changed each item and when | So crews know what's on the truck and where to find it. |
| **Equipment and chain records** | Chainsaws and ropes on each truck, problems reported on them, rope length changes, and chain counts logged at the end of the day — with who logged them and when | To keep equipment safe and track chain use. |
| **Service records** | Service type, date, odometer, shop, notes, and costs (costs are visible only to managers and people your fleet's owner allows to see them) | Maintenance history and sign-off. |
| **Scanned receipts** | A PDF of each service receipt someone chooses to scan or add, and what was read from it: shop, date, reading, work, prices, and any names or addresses printed on it. Only managers and people your fleet's owner allows to see costs can open the PDF; the person who scanned it can see its details until a manager deals with it. | Service history, and spotting possible double charges. |
| **Notification token** | For managers who turn on instant defect alerts: a code that identifies their phone to Apple's notification service. It's deleted when they sign out, turn the alerts off or delete their account. | To send instant alerts when a driver reports a problem. |
| **App crash and problem reports** | Only if you tap Send after the app crashes, or use Report an App Problem: your name and account ID, what you wrote, the app version, iPhone model and iOS version, and for a crash, the iPhone's own report of where in the app it happened. Your fleet's managers don't see these. | So we can fix the app. |
| **Technical data** | Information our providers need to deliver the service, such as IP addresses in server logs, and records of each instant alert sent (the fleet and account IDs involved and whether delivery worked), which our hosting provider keeps for about 30 days | Security, reliability and fixing delivery problems. |

**Inspection records show who did what and when.** If you use the app at work, your inspections and reports are visible to your fleet's managers.

## What we don't collect

- **No location tracking.** The app doesn't use GPS. When you attach a photo, the app re-processes it, which removes embedded location data.
- **No advertising, analytics or tracking.** We don't use advertising identifiers, analytics tools or third-party tracking. We don't sell or share personal information for advertising.
- **No contacts and no other photos.** The app only accesses photos you choose to attach, and the camera only when you choose to take a photo or scan a receipt, VIN or tire sticker.
- **No access to your calendar.** When you add a reminder or a planned day to your calendar, the phone's own New Event screen opens and you choose whether to save it. The app can't read your calendar, and the event is then kept by your calendar service (for example iCloud or Google), not by us.

## Who can see your information

- **Members of your fleet**, according to their role:
  - Managers can see all of the fleet's data, unless an owner has limited what they see. Owners can also download a copy of it to keep, connect their own Dropbox account to receive a copy every night, and put deleted or changed records back from a copy; the uploaded copy is deleted from our storage after 30 days. We don't control copies they've saved.
  - Mechanics, drivers and viewers can see the vehicles they have access to, those vehicles' defects and checklists, and fellow members' names and roles. They can't see other members' email addresses or phone numbers; only managers can. They can't see service costs unless an owner allows it.
- **Our service providers:** Google Firebase (Google Cloud) hosts the database, authentication, photo storage and notification delivery on our behalf, under Google's data processing terms. Apple delivers notifications to iPhones. Under Google's terms, Google doesn't use this data to target ads.
- **Anthropic**, only if a manager turns on receipt scanning: each scanned receipt is sent to Claude, Anthropic's AI service, which reads it. The app asks each person to agree before their first scan. Only the receipt itself is sent, not the fleet's other records. Anthropic says it deletes what its business customers send within 30 days, except where the law or enforcing its usage rules requires keeping it longer. A person, not the AI, decides what's added to a truck's records.
- **The US government's vehicle database (NHTSA):** when someone scans or types a VIN while adding or editing a vehicle in the iPhone app, the app sends that VIN to NHTSA's public database to look up the vehicle's details. Only the VIN is sent, with no name, email or fleet information; as with any internet request, NHTSA can see the device's IP address. VINs and tire stickers are read on the phone, and those pictures aren't saved or sent.
- **Us (Tailgate Labs):** as the people who run the app, we can technically access the database and file storage, including every fleet's records, photos and receipts. We only do so to operate, support and secure the app, for example to fix a problem you report, at a fleet's request, or to investigate misuse. We don't browse fleets' data for any other reason, and we don't sell it or use it for advertising.
- **Legal requirements:** we, or our providers, may disclose information if required by law.

Members of one fleet can't see another fleet's data through the app. This is enforced by server-side security rules, not just hidden in the app.

## Where information is stored

- **Our servers:** data is stored in Google Cloud data centers in the **United States** (us-central1). Some authentication data may be processed in other locations by Google.
- **Your phone:** a copy of your fleet's data is kept on your device so the app works without a connection. It's protected by iOS data protection, and it's erased when you sign out. Photos and receipts waiting to upload are kept on the device until they upload. A checklist you start but haven't submitted is saved on the device until you submit or discard it; it isn't sent to anyone until then.
- **The website:** if you use the Jabroni Jalopies website, your browser keeps the same kind of copy (your sign-in, a copy of your fleet's data, unsubmitted checklists and photos waiting to upload) in its own storage on your device, and it's erased when you sign out. The website uses no cookies for tracking, and no advertising or analytics. Copies of defect photos you've viewed or uploaded (and, for managers, photos of open problems) are also kept on the device, up to 100 MB, so they can be seen without signal; they're erased when you sign out, and you can clear them under Settings → This Phone.

## How long we keep it

- Inspection records, closed defect reports and their photos, service records, scanned receipts, chain logs and rope length changes are **kept until the fleet deletes them** or the fleet itself is deleted. They aren't deleted automatically.
- App crash and problem reports are **deleted automatically six months** after they're sent.
- Other records, such as vehicles, truck contents, checklists, maintenance reminders and member profiles, are kept until the fleet deletes them or the fleet is deleted.
- Fleet owners can delete old records at any time.
- **When you leave a fleet or delete your account:**
  - Your login, your profile, and your membership in each fleet are deleted.
  - Inspections and reports you submitted stay in the fleet's records, labelled with your name, until they're deleted as described above. They're part of the fleet's vehicle history.
  - If you were the only member of a fleet, all of that fleet's data is deleted.

## Your choices and rights

- **Edit your profile** in each fleet under Settings.
- **Delete your account** in the app under Settings → Delete Account.
- **Ask for access, correction or deletion** by contacting us at **[tailgatelabshr@icloud.com](mailto:tailgatelabshr@icloud.com)**. We may need to involve your fleet's managers for fleet records. Depending on where you live, you may have additional rights:
  - **EU/UK (GDPR):** you can object, restrict processing, port your data, and complain to a supervisory authority.
  - **California (CCPA/CPRA):** you can know what we collect, delete it, correct it, and not be discriminated against for exercising these rights. We don't sell or share personal information.

## Security

- Data is encrypted in transit and at rest by our hosting provider.
- Access is controlled by per-fleet, per-role security rules on the server.
- No system is perfectly secure. If your phone is lost, ask a fleet manager to remove you from the fleet, and change your password.

## Children

The app is intended for people operating vehicle fleets. It isn't directed to children under 16, and we don't knowingly collect their information.

## Changes

If we change this policy, we'll update the effective date above. For significant changes, we'll also email fleet managers before the change takes effect.

## Contact

Tailgate Labs
Email: [tailgatelabshr@icloud.com](mailto:tailgatelabshr@icloud.com)
