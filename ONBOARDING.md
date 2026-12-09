# Onboarding playbook

How to bring each kind of customer onto freecall.ng. Same product, different route in. Prices are in `public/pricing.html` and on Whop (product "freecall.ng Business Line").

## The five steps every customer goes through

1. **Qualify (5 minutes).** How many calls a day? Who answers? How many people on the team? Where do customers find them (Instagram, WhatsApp, website, print)?
2. **Create the line.** Self-serve at `/app`, or you create it for them in `/admin` > Businesses > Onboard a business (section 4 of the README). Pick a short link name (`mama-put`).
3. **Set it up with them.** Greeting, hours, time zone, recording on or off, team invites. Print or download the QR code.
4. **Test together (10 minutes).** They call their own link from a second phone on mobile data. An agent answers. They also test voicemail. Agents tap **Turn on alerts**. Do this before you leave the call.
5. **Launch and follow up.** Put the link in the Instagram bio and WhatsApp profile. After 3 days and again after 14 days, check History and Reports with them. If they need more than one team member, move them to a paid plan.

Rule: a customer is "activated" when they have received at least one real call. Chase that number.

## 1. Small businesses (self-serve)

- **Who:** shops, restaurants, salons, clinics, tutors, fintech agents, anyone who sells over Instagram or WhatsApp.
- **Route:** they sign up at `/app`, or join the early-access list on the home page and you invite them.
- **You do:** send the how-to page (`/how-to-use`), book one 15-minute setup call, run the test in step 4.
- **Money:** Free plan first. Move to Starter when a second person needs to answer calls. They buy on the pricing page using the **same email** as their account.
- **Message you can send:** "Hi [name], I set up a free call line for [business]. Customers tap this link, call you without airtime, and you answer on your phone: freecall.ng/[link]. Want me to walk your team through it for 10 minutes?"

## 2. Agencies (social media, web and marketing agencies)

- **Why they matter:** one agency can bring 10 to 50 client businesses.
- **Route:** the agency creates one account. For each client you either (a) onboard the client business from `/admin` and make the agency contact its owner with an owner code, or (b) have the client create their own business and the agency joins as an admin.
- **Billing:** each client business is its own plan. The agency can buy the plan for the client using the client owner's email, or the client buys it themselves. Keep the email rule in mind: the plan goes to the business owned by the email used at checkout.
- **Offer:** a pilot of 2 or 3 clients on Free or Starter for 30 days, then your normal prices. Ask for a case study from the best result.
- **Affiliate note:** the Whop product currently has the Whop global affiliate program enabled at 30 percent. If you want to pay agencies a referral commission, use that. If you do not want it, turn it off in the Whop product settings.

## 3. Organisations (NGOs, schools, clinics, churches, government services, large companies)

- **Route:** contact form or direct outreach. Use the **NGO pilot** plan (5 team members, 90 days of recordings) set from `/admin` > Businesses.
- **Paperwork first.** Track the letter of intent, MOU and pilot start date in the admin partnerships view (migration 007). Send the privacy notice and acceptable use policy before they start. Have the Nigerian data-protection lawyer review those pages before you sign anyone.
- **Set up:** one business per organisation. Use the playbooks and guided-support features for call scripts. Turn recording off by default for clinics and anything sensitive, and say so in writing.
- **Pilot rhythm:** week 0 setup and test, week 2 review of Reports, week 4 decision. Convert to Growth or Business, or a custom arrangement via the contact form.
- **Not for emergencies.** Say this in every proposal. The call page already says it.

## 4. Marketplaces and platforms (many sellers under one roof)

- **Model:** every seller gets their own call link. The marketplace puts a **Call seller** button on each seller page using the website snippet: `<script src="https://YOUR-SITE/widget.js" data-business="seller-link-name" async></script>`.
- **Onboarding sellers in bulk:** onboard sellers from `/admin` in batches. Share the owner code with each seller on WhatsApp. Ask for a short list: seller name, desired link name, owner email.
- **Commercial options:** the marketplace pays per seller (Starter each) or you quote one custom fee. Use the contact form and agree it in writing first.
- **Check before launch:** call volume per seller, who answers, opening hours. A seller with nobody to answer should use voicemail and callbacks, not live calling.

## 5. Other places to find customers

- **Communities and creators:** WhatsApp groups, Telegram channels, Whop and Discord communities for small-business owners. Offer a free setup in exchange for a post.
- **Directories and Google listings:** businesses can use the link as the profile link and the QR code on printed material.
- **Bank and fintech agents, schools and church offices:** one call link per branch.
- **Referral loop:** at the end of the rating screen, ask happy businesses for one introduction.

## Handling a new signup that you did not set up

1. New business appears in `/admin` > Businesses. Message the owner within one day with the how-to link.
2. If they have not received a call after 7 days, send: "Have you put your link in your Instagram bio yet? I can do it with you in 5 minutes."
3. Free plans that reach the team limit see the upgrade buttons in Account.

## Checklist before you announce to anyone

- [ ] Migrations 002 to 011 run in Supabase (or the one setup file for a new project).
- [ ] Cloudflare variables set: TURN keys, `SUPABASE_*`, VAPID keys, `WHOP_WEBHOOK_SECRET`, `CRON_SECRET`.
- [ ] Whop webhook created and one test purchase switched a plan on.
- [ ] Two-phone test passed, including a locked phone and a recording.
- [ ] CAC number and office address filled in on About, Contact and Privacy; legal pages reviewed.
- [ ] Admin passwords changed (README, Security).
