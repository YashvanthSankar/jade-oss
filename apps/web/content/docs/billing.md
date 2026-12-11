# Plans and billing

What the hosted Jade costs, what Free includes, and what happens if a payment fails or a plan ends. A self-hosted Jade is free and has none of this. Payments go through Razorpay.

## Plans

| Plan | Price (example) | What you get |
| --- | --- | --- |
| Free | ₹0, no card | One person (the owner; no members or viewers), 3 active projects, 2 active agent keys, 7 days of agent-run history. |
| Pro | e.g. ₹999 a month | One person, unlimited projects, agent keys and history. |
| Team | e.g. ₹799 a seat a month | Seats are owners and members, at least 2. Viewers are free. Unlimited everything. |
| Self-host | Free | Run Jade on your own server. See [Self-hosting](/docs/self-hosting). |

The prices here are examples. What you pay is always what your server's Razorpay plans say, and Settings → Billing and the home page show exactly that.

- Every new workspace starts on **Free**. There is no trial and nothing to cancel.
- **Agents are unlimited** on Pro and Team. Agent keys are never seats.
- **Founder price.** The first 10 workspaces on the server to start a paid plan pay the founder price **for life** (for example ₹499 a month on Pro, ₹499 a seat a month on Team), on Pro or Team. If you cancel and come back, you keep it. Settings → Billing shows how many places are left, from the real count. A place is held for your checkout until its first charge ("Founder price held for this checkout"); a hold that never turns into a charge goes back after 24 hours.
- The app always shows the prices of the server's Razorpay plans, so what you see is what Razorpay charges. Taxes (GST) aren't added by Jade.

## Free's limits

Free's limits are checked when you make something new. Nothing is ever taken away. When you reach one, Jade says which, with an **Upgrade** link:

| You try to | Jade says |
| --- | --- |
| Make a 4th project | "Free includes 3 projects. Archive one or upgrade to Pro." |
| Make a 3rd agent key | "Free includes 2 agent keys. Revoke one or upgrade to Pro." |
| Invite anyone | "Free is for one person. Upgrade to Team to invite people." |

- Archived projects, revoked keys and the built-in Inbox don't count.
- In mission control, a run that ended more than 7 days ago is hidden. It isn't deleted, and a paid plan shows it again.
- Agents hitting a limit get the same words, plus where the owner can upgrade.

## Choosing a plan

**Settings → Billing → Choose Pro** or **Choose Team**. Only owners can. Razorpay's checkout opens on the page; once you have paid, Settings → Billing shows the plan. If the checkout window doesn't open, use **Open Razorpay's page** instead.

- Team starts with the seats you have now (at least 2).
- Pro is for one person: if anyone else is in the workspace (viewers too), remove them first, or choose Team.
- Members and viewers can see the plan, but not change it.

## Discount codes

A discount code gives **the first month of Pro for ₹10**, then normal Pro. Under Pro in Settings → Billing, choose **Have a code?**, enter it and **Apply**: Jade shows "₹10 for the first month, then ₹999/month. Cancel any time.", and **Choose Pro** uses it. Razorpay charges the ₹10 when you set up the payment, and the card mandate is for Pro's normal price. Settings → Billing then reads "Pro · ₹10 first month · then ₹999/month from 9 Jan", with "Cancel before 9 Jan to pay nothing more". On that date Pro's first ₹999 charge is made and the plan carries on as normal Pro. If that charge fails, or hasn't gone through yet ("Pro · first ₹999 charge pending"), the usual 7 days apply from that date; then the workspace moves to Free. Cancel during the first month and nothing more is ever charged: the workspace stays on Pro until that date, then moves to Free (nothing is deleted). A code is always normal Pro: it never takes a founder place.

- Codes are for Pro only (not Team), and a workspace can use one code, once. One person can have one code checkout open at a time; it can be paid for 30 minutes. A use is counted when the ₹10 is paid.
- A code can be used a set number of times, and may have an end date.

The server admin makes codes in **Settings → Admin → Discount codes** (the code, how many uses, 50 by default, and an optional end date), sees how many are used, and switches a code off or on. Codes are never deleted.

## Seats

On Team, Jade changes the subscription whenever the seat count changes: someone joins, leaves, is removed, or moves between member (or owner) and viewer. Razorpay works out the difference. If Razorpay can't be reached, Jade tries again every hour, and Settings → Billing says the update is waiting. If Razorpay refuses the change, Settings → Billing shows what Razorpay said.

On Pro, you can't invite anyone: "Pro is for one person. Switch to Team to invite people." **Switch to Team** in Settings → Billing changes the plan at once.

## Managing billing

Everything is in Settings → Billing (owners):

- **Invoices**: every invoice of the plan, with a link to Razorpay's page for it.
- **Cancel plan**: two clicks. A paid-up plan stays until the end of the period you paid for, then the workspace is on Free. A plan whose last payment failed, or one never charged, ends at once (there is no paid time left). A cancellation can't be undone at Razorpay; once it ends, choose a plan again.
- **Changing your card**: when a payment has failed, **Pay now** opens Razorpay's page, where you can pay with any card. Otherwise Razorpay doesn't let a card be swapped on a running plan: to change your card, cancel and subscribe again.

## If a payment fails

Everything keeps working for **7 days** from the first failure. Owners see "Payment failed: pay by 12 Feb to keep your plan" at the top of the app and in Settings → Billing, with **Pay now**. Razorpay tries the card again during that time. If it is still failing after 7 days, the workspace moves to Free, and later retries of that same failing plan don't start the 7 days again. A first payment that fails gives no grace: the workspace simply stays on Free until a payment goes through.

## When a paid plan ends

A cancelled plan (at the end of its paid month), or one whose payment still fails after 7 days, moves the workspace to **Free**. **Nothing is deleted.**

If the workspace has more than Free allows (more projects, agent keys or people):

- everything keeps working for the workspace's **billing owner** (the owner who paid for the plan, or else the earliest owner), except making more (a new project, key or invite);
- everyone else, other owners too, becomes **read-only**, and nobody can be given more access (promoting someone is refused on Free): they can still sign in, see, search and export everything, but their changes answer `402 payment_required`, and they see "Read-only: Free has one writer, <name>". The billing owner sees "Free has one writer: you. Upgrade to let everyone edit." Agent keys they made can read but not write; their agents get this message to pass on: "This Jade workspace is on the Free plan, where only one person can make changes, so this change wasn't saved. Ask its owner to upgrade at https://jade.example.com/settings/billing."
- owners see a quiet line at the top of the app until they upgrade, or remove what is over the limit.

Choose a plan again and everything works for everyone at once.

## Exempt workspaces

The person who runs the server (the server admin) never pays for their own workspaces. They can also mark any workspace **exempt** from a short list at **Settings → Admin**. Exempt workspaces have no limits. Removing the mark puts the workspace back on its own plan (Free, unless it pays).

## Running your own hosted server

Billing works only with `JADE_HOSTED=true` and the seven Razorpay values set (see [Self-hosting](/docs/self-hosting)): the key id and secret, the webhook secret, and four monthly plans (`RAZORPAY_PLAN_SOLO` is Pro, `RAZORPAY_PLAN_TEAM` is per seat, and the two founder plans). Until all seven are set:

- Settings → Billing says "Billing isn't set up on this server yet", and the pricing section of the home page doesn't show;
- Free's limits aren't applied (nobody could upgrade);
- the API logs one warning when it starts.

If you change a `RAZORPAY_PLAN_*` value after people have subscribed, keep the old plan id in `RAZORPAY_PLAN_LEGACY_IDS` (for example `plan_old1:team,plan_old2:founderPro`), or their subscriptions stop being recognised.

To test a real payment without paying for Pro, set `RAZORPAY_PLAN_TEST` to a small monthly plan (₹10). Only the server admin sees it, as "Pay ₹10" under the plans on Settings → Billing. It works in the admin's own workspaces too, which stay exempt. While it runs the workspace shows Pro, marked "₹10 test". It never takes a founder place, and "Cancel test" ends it at once (an exempt workspace is exempt again).

Discount codes don't need `RAZORPAY_PLAN_TEST`. A code's subscription is on the normal Pro plan (`RAZORPAY_PLAN_SOLO`), with `start_at` 30 days ahead and a ₹10 add-on that Razorpay charges with the authorisation payment; the subscription is then `authenticated`, and its first plan charge is at `start_at`. Codes redeemed before this change were one-cycle subscriptions on the ₹10 plan; they run until they end. `RAZORPAY_PLAN_TEST` must be a plan of its own: if it is the same id as another plan, it is ignored and the API logs a warning.

**Never charged twice.** A checkout runs one at a time per workspace, and before a new subscription is made, every older one of the workspace that isn't over at Razorpay is cancelled there. If an older plan is charged anyway (say, a payment link Razorpay emailed earlier), Jade cancels it at once (if Razorpay can't be reached, it keeps trying every hour) and owners see a notice they can dismiss: "We cancelled an older plan that was charged for this workspace. We'll refund it and contact you by email." (or "Write to <address> for a refund." when `BILLING_CONTACT` is set). Every workspace with a refund due is listed in Settings → Admin until the admin marks it refunded.

**Seats on Team** change only while the subscription is authorised or active (Razorpay refuses otherwise); Jade sends the count again when it becomes active. If Razorpay refuses a seat change on an active plan, Settings → Billing shows its words and nobody new can join until the seats are in step.

Razorpay sends its events to `https://<your host>/api/v1/billing/webhook`. Jade checks each event's signature, ignores an event it has seen before, and asks Razorpay for the current state instead of trusting the event, so events can arrive in any order. Every subscription Jade creates carries the note `app: jade` and the workspace; events about anything else (another app sharing the Razorpay account) are answered and ignored.
