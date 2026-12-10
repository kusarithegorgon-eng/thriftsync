# ThriftSync

[![Open in Bolt](https://bolt.new/static/open-in-bolt.svg)](https://bolt.new/~/sb1-bahr8krs)

## Run ThriftSync with Supabase

The frontend connects directly to Supabase for authentication, database
queries, storage, and Edge Functions. No local MariaDB server or API is needed.

1. Apply the SQL files in [`supabase/migrations`](./supabase/migrations) in
   timestamp order. For an existing project whose earlier migrations are
   already applied, apply the new
   [`checkout migration`](./supabase/migrations/20261011000000_add_atomic_checkout.sql),
   [`auction migration`](./supabase/migrations/20261011010000_complete_auction_modes.sql),
   [`bulk moderation migration`](./supabase/migrations/20261011020000_add_bulk_listing_moderation.sql),
   [`bid error fix`](./supabase/migrations/20261013000000_fix_place_bid_message_ambiguity.sql),
   [`order fulfillment migration`](./supabase/migrations/20261013010000_add_order_fulfillment_flow.sql),
   [`marketplace trust features`](./supabase/migrations/20261107000000_add_marketplace_trust_and_live_features.sql),
   [`checkout payment metadata`](./supabase/migrations/20261108000000_add_checkout_payment_metadata.sql),
   [`auction settlement and winner notifications`](./supabase/migrations/20261118000000_settle_ended_english_auctions.sql),
   [`one-to-one barter workflow`](./supabase/migrations/20261118110000_complete_one_to_one_barter.sql),
   [`barter messaging`](./supabase/migrations/20261118130000_add_trade_conversations.sql),
   [`cash-on-delivery payment method`](./supabase/migrations/20261118140000_add_cash_on_delivery_payment_method.sql),
   [`PayMongo inventory reservations`](./supabase/migrations/20261120100000_reserve_inventory_during_paymongo_checkout.sql),
   [`content moderator roles`](./supabase/migrations/20261120110000_add_content_moderator_role.sql),
   [`auction payment deadlines`](./supabase/migrations/20261120120000_add_auction_payment_deadlines.sql),
   [`account recovery and enforcement`](./supabase/migrations/20261120130000_account_recovery_enforcement.sql),
   [`moderator policy actions`](./supabase/migrations/20261120140000_moderator_policy_actions.sql),
   [`audit history and admin overview`](./supabase/migrations/20261120150000_audit_history_admin_overview.sql),
   [`buyer ratings, rewards, and listing signals`](./supabase/migrations/20261121150000_marketplace_trust_growth_features.sql),
   [`courier delivery workflow`](./supabase/migrations/20261121160000_add_courier_delivery_actor.sql),
   [`live auction integrity and listing edits`](./supabase/migrations/20261121170000_live_auction_integrity_and_listing_edits.sql),
   [`seller-managed couriers`](./supabase/migrations/20261121180000_add_seller_managed_couriers.sql),
   [`shared buyer/seller accounts`](./supabase/migrations/20261121190000_shared_buyer_seller_accounts.sql),
   [`delivery chat`](./supabase/migrations/20261121200000_add_delivery_chat.sql),
   [`delivery chat unread state`](./supabase/migrations/20261121210000_delivery_chat_unread_state.sql),
   [`courier delivery photo proof`](./supabase/migrations/20261121220000_delivery_photo_proof.sql),
   [`locker fulfillment retirement`](./supabase/migrations/20261123080000_retire_locker_fulfillment.sql),
   [`inventory recovery and order cancellation`](./supabase/migrations/20261123081500_inventory_recovery_and_order_cancellation.sql),
   [`listing condition and photo completeness`](./supabase/migrations/20261123081501_require_listing_condition_disclosure.sql),
   [`marketplace notifications and reminders`](./supabase/migrations/20261123081600_marketplace_notifications_and_reminders.sql),
   [`automated proxy bidding`](./supabase/migrations/20261123081601_enable_proxy_auction_bidding.sql),
   [`verified exchange reviews`](./supabase/migrations/20261123081602_trade_exchange_reviews.sql),
   [`seller performance analytics`](./supabase/migrations/20261123081603_seller_performance_analytics.sql),
   [`private recently viewed history`](./supabase/migrations/20261123081700_recently_viewed_listings.sql),
   [`private seller identity verification`](./supabase/migrations/20261123081800_seller_identity_verification.sql),
   [`QR-confirmed local pickup handoff`](./supabase/migrations/20261123081850_local_pickup_qr_confirmation.sql),
   [`order transaction complaints`](./supabase/migrations/20261123081900_order_transaction_complaints.sql),
   [`complete content moderation workflow`](./supabase/migrations/20261123100000_complete_content_moderation_workflow.sql),
   [`verified courier driver licenses`](./supabase/migrations/20261123110000_require_verified_courier_license.sql),
   [`automated Smile ID verification`](./supabase/migrations/20261123120000_smile_id_automated_verification.sql),
   [`Stripe checkout and payment metadata`](./supabase/migrations/20261209130000_add_stripe_checkout.sql),
   and any subsequent migrations in timestamp order in the Supabase SQL Editor.
2. Copy `.env.example` to `.env` and set `VITE_SUPABASE_URL` and
   `VITE_SUPABASE_ANON_KEY` from your Supabase project's API settings. The
   publishable/anon key is intended for frontend use; never put a service-role
   key in the Vite environment. Stripe credentials are server-side Supabase
   Function secrets only; never put them in a `VITE_` variable. Also set the three `VITE_EMAILJS_*`
   values for the Contact Us form using a separate
   `VITE_EMAILJS_CONTACT_TEMPLATE_ID`. Configure that EmailJS template with
   `name`, `email`, `title`, and `message` variables, and set the recipient to
   your support inbox rather than a value supplied by the form. Seller order
   emails require a separate transaction template configured with a dynamic
   `{{to_email}}` recipient and the buyer/order variables described below.
   For a hosted frontend, configure the Supabase URL and publishable/anon key
   in the hosting provider's build environment, then rebuild/redeploy the
   frontend.
   The signed-in account menu includes **Switch account**. Sign in once with
   each account on the same browser to add it to the account list; its session
   is remembered locally in browser storage so you can switch without
   re-entering credentials. Use this only in a trusted browser profile, since
   saved sessions remain usable by anyone with access to that profile. When
   signing out of an account not yet saved for future switching, choose whether
   to keep it on this device or sign out without saving. The switcher can remove
   saved accounts from this device.
3. In Supabase Dashboard, open Authentication settings and enable email
   confirmations. In the Confirm signup email template, include Supabase's
   `{{ .Token }}` value so users receive a one-time code (six digits by default;
   the length follows your Supabase Auth configuration). The EmailJS template
   ID is separate from Supabase Auth and cannot verify accounts.
   Add the frontend origin to Supabase Auth's allowed redirect URLs so recovery
   links and driver invitations return to the app.
   The auth page also supports Google, Facebook, and X OAuth. Enable each
   provider in Supabase Auth, configure its client credentials and callback URL,
   and allow the frontend origin as a redirect URL. The X button uses
   Supabase's `x` provider (OAuth 2.0).
   System administrators can assign the separate Content Moderator role.
   Moderators review listing and user reports, record decisions, escalate
   sensitive cases, and can report individual buyer/seller or delivery-chat
   messages without receiving unrestricted chat access. Reporters can track
   their case status in **My Reports** and receive in-app status notifications.
   Configure the Supabase **Invite user** email template to include its
   confirmation link; invited drivers use it to create their password.
4. Deploy the `auction-ops` Edge Function in `supabase/functions/auction-ops`
   and set its Supabase secrets as required by that function. Redeploy it after
   updating the function source. Deploy `supabase/functions/thrift-crawl` to
   the same project as `VITE_SUPABASE_URL` for server-calculated Cebu arrival
   estimates and boutique-hours alerts, for example
   `npx supabase functions deploy thrift-crawl --project-ref <project-ref>`.
   Deploy `stripe-checkout` and `stripe-webhook` to the same Supabase project
   as `VITE_SUPABASE_URL`, and apply
   [`Stripe checkout and payment metadata`](./supabase/migrations/20261209130000_add_stripe_checkout.sql):

   ```sh
   npx supabase functions deploy stripe-checkout --project-ref <project-ref>
   npx supabase functions deploy stripe-webhook --no-verify-jwt --project-ref <project-ref>
   npx supabase secrets set STRIPE_SECRET_KEY=sk_test_... APP_URL=https://your-frontend.example --project-ref <project-ref>
   ```

   In Stripe Dashboard, create a webhook endpoint at
   `https://<project-ref>.supabase.co/functions/v1/stripe-webhook` and subscribe
   to `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, and `checkout.session.expired`.
   Then save that endpoint's signing secret:

   ```sh
   npx supabase secrets set STRIPE_WEBHOOK_SECRET=whsec_... --project-ref <project-ref>
   ```

   Set
   `APP_URL` to the exact frontend origin (for local development, such as
   `http://localhost:5173`). Both Stripe return URLs are restricted to this
   origin. Use Stripe test keys and a test webhook endpoint while testing, then
   configure live keys and the live webhook separately.

   Online payments go to ThriftSync's Stripe account. Seller payouts are
   handled manually outside the app; Stripe Connect and automated payouts are
   not implemented. Checkout Sessions disable Stripe Managed Payments because
   this integration does not configure its required product tax codes. Stripe
   Checkout displays the payment methods enabled and eligible for the Stripe
   account and buyer's location. Checkout also offers
   **Pay on receipt** for courier delivery and boutique pickup. Pay-on-receipt
   orders require the buyer to pay the seller or courier at handoff. For courier
   orders, the courier confirms cash collection in the app, but the app does not
   hold, transfer, or remit that cash or calculate a seller payout.

   Redeploy the updated `paymongo-checkout` function so its cleanup job ignores
   Stripe sessions:

   ```sh
   npx supabase functions deploy paymongo-checkout --project-ref <project-ref>
   ```

   Keep the existing PayMongo secret configured while old PayMongo sessions
   may still need verification; new online checkouts use Stripe. The function
   also handles pay-on-receipt orders and seller email notifications.
   For local development, use `APP_URL=http://localhost:5173` as a Supabase
   Function secret. Do not put Stripe keys in the frontend `.env`.

   Deploy `supabase/functions/invite-courier` to the same Supabase project:

   ```sh
   npx supabase functions deploy invite-courier --no-verify-jwt --project-ref <project-ref>
   npx supabase secrets set APP_URL=https://your-frontend.example --project-ref <project-ref>
   ```

   Set `APP_URL` to the frontend origin (use `http://localhost:5173` for local
   development). It is used only as the trusted redirect target for driver
   invitation emails and must be allowed in Supabase Auth's redirect URL list.
   Gateway JWT verification is disabled for this function so unauthenticated
   browser preflight requests can reach its CORS handler; the function itself
   still validates the seller's bearer token before processing any POST.

   Automated seller identity and courier license checks use Smile ID's hosted
   web flow. Create a Smile ID partner account and sandbox API credential, then
   set the credentials only as Supabase Edge Function secrets and deploy the
   `smile-kyc` function:

   ```sh
   npx supabase functions deploy smile-kyc --no-verify-jwt --project-ref <project-ref>
   npx supabase secrets set \
     SMILE_ID_PARTNER_ID=<sandbox-partner-id> \
     SMILE_ID_API_KEY=<sandbox-api-key> \
     SMILE_ID_ENVIRONMENT=sandbox \
     APP_URL=https://your-frontend.example \
     --project-ref <project-ref>
   ```

   Add `https://<project-ref>.supabase.co/functions/v1/smile-kyc` as the
   callback URL in Smile ID's sandbox security settings. The function verifies
   Smile ID's webhook signature and separately validates the user's bearer
   token for session creation. Use sandbox credentials first; production keys
   and production callback configuration are separate. Check Smile ID's current
   pricing and data-retention terms before enabling production verification.
   Clean verification images are not retained by ThriftSync; images for
   exception cases are private and require an administrator to log a reason
   before viewing. Manual document upload remains available if the provider is
   not configured.

   Stripe checkout reserves each listing for 20 minutes. Stripe Checkout
   sessions have a 30-minute provider minimum; a cleanup job expires abandoned
   sessions at the local reservation deadline. To expire abandoned Stripe
   sessions and release their listings automatically, enable `pg_net` and
   schedule the function once per minute in the Supabase SQL Editor. Store the
   project's service-role key in Vault (never in source code):

   ```sql
   CREATE EXTENSION IF NOT EXISTS pg_net;
   SELECT vault.create_secret(
     '<project-service-role-key>',
     'stripe_checkout_cleanup_service_role_key'
   );
   SELECT cron.schedule(
     'stripe-checkout-cleanup',
     '* * * * *',
     $$
       SELECT net.http_post(
         url := 'https://<project-ref>.supabase.co/functions/v1/stripe-checkout',
         headers := jsonb_build_object(
           'Content-Type', 'application/json',
           'Authorization', 'Bearer ' || (
             SELECT decrypted_secret
             FROM vault.decrypted_secrets
             WHERE name = 'stripe_checkout_cleanup_service_role_key'
           )
         ),
         body := '{"action":"cleanup_expired"}'::jsonb
       );
     $$
   );
   ```

   Replace the placeholders before running the SQL. If Stripe reports a
   payment still in progress, cleanup keeps the listing reserved and retries
   rather than releasing inventory while payment may still succeed.

   Seller order emails are sent by the `paymongo-checkout` Edge Function after
   checkout. Create a dedicated EmailJS transaction template (do not reuse a
   signup/MFA or Contact Us template) with `{{to_email}}` as the recipient and
   `{{buyer_name}}`, `{{buyer_email}}`, `{{boutique_name}}`, `{{order_items}}`,
   `{{order_ids}}`, `{{order_total}}`, `{{delivery_methods}}`, and
   `{{payment_notice}}` in its content.
   Set `EMAILJS_SERVICE_ID`, `EMAILJS_ORDER_TEMPLATE_ID`, and
   `EMAILJS_PUBLIC_KEY` as Supabase secrets. Email failure is reported after
   checkout; the buyer and item still appear in the seller dashboard.
5. Install Node.js 20 or later, run `npm install`, then run `npm run dev`.
   Open the local URL printed by Vite, usually `http://localhost:5173`.

### Courier delivery workflow

Apply the courier delivery, seller-managed couriers, and shared buyer/seller
account migrations above, plus the delivery chat, unread-state, and delivery
photo proof migrations and verified courier driver license migration, then
deploy `invite-courier`. Every account can shop
and sell; a user must own an active boutique before the delivery-driver tools
become available in **Seller Dashboard → Transaction History**. The boutique
owner can invite a new driver by name and email, or link an existing active
courier account by its email. The invited driver receives an email link to
create a password. For each paid courier order, the boutique owner chooses one
of their active drivers and gives them the
private pickup code in person. Administrators do not create courier accounts
or assign drivers to orders. Drivers accept jobs in **Courier Deliveries**,
but first must verify a driver license. Smile ID can automatically approve a
clear, matching, unexpired license; flagged cases and manual-upload submissions
require administrator review. Only an approved, unexpired license can be
assigned or used to access delivery jobs and delivery chat. Sensitive images
are not exposed in the admin queue; viewing them requires a logged access
reason, and they can be permanently deleted after review while retaining the
outcome.
verify the pickup code, and confirm arrival with the buyer's private delivery
code. The buyer sees the delivery code after the driver collects the parcel.
Delivery progress is recorded in events, and a driver can access only jobs
assigned by sellers who have linked and activated that driver's account.
Existing driver assignments are linked to their order's seller when the
seller-managed couriers migration runs.

To test seller-managed delivery in a development project:

Apply the
[`courier license demo bypass migration`](./supabase/migrations/20261208193000_courier_license_demo_bypass.sql)
and deploy `simulate-courier-license` to a dedicated development/demo Supabase
project. The button appears automatically under Vite development mode, or can
be enabled in a demo frontend build with `VITE_ENABLE_DEMO_BYPASS=true`. The
Edge Function additionally requires the server-side secret
`DEMO_BYPASS_ENABLED=true`; set it only on an isolated development/demo
project, never on a production marketplace. The server checks the signed-in
account is an active courier and records an explicitly simulated approval with
a one-year expiry and audit note. No document is uploaded or verified.

```sh
npx supabase functions deploy simulate-courier-license --no-verify-jwt --remote=YOUR_DEMO_PROJECT_REF
npx supabase secrets set DEMO_BYPASS_ENABLED=true --remote=YOUR_DEMO_PROJECT_REF
```

Replace `YOUR_DEMO_PROJECT_REF` with the **Reference ID** of the isolated
development/demo project shown by `npx supabase projects list`; do not type
angle brackets. This CLI version uses `--remote` for a project ref or branch.

Gateway JWT verification is disabled for this function so browser CORS
preflights can reach it; the function itself validates the bearer token and
requires an active courier account before calling its service-role-only RPC.

1. Sign in to an account that owns a boutique and open **Seller Dashboard →
   Transaction History**. Registration no longer asks users to choose buyer
   or seller; create a boutique from **Start Selling** if the account does not
   already own one.
2. Invite a new driver with a name and email. Open the invitation email in a
   separate browser session, follow the link, and set the driver's password.
   The driver account should open **Courier Deliveries** with only the
   **ThriftSync Courier** header and log-out control.
3. Place a courier order as a buyer and complete its payment so the order is
   awaiting fulfillment. Sign back in as the seller, select one of your active
   drivers, and assign the order.
4. Sign in as that driver and accept the job. In the buyer's **My Orders**,
   verify **Chat with Courier** opens a slide-over drawer instead of showing
   messages inside the order card. Leave it closed, send a message from the
   courier workspace, and verify the buyer sees an unread count that clears
   after opening the drawer. The chat is private to those two participants;
   access codes should only be shared at handoff.
5. Confirm the seller sees the driver's name, tracking code, and private pickup
   code. Enter the pickup code in the courier workspace.
   After pickup, verify that the buyer can see the delivery code. At handoff,
   the driver must capture a photo using the live camera preview before
   confirming delivery; gallery uploads are not offered. Verify the buyer and
   courier can view the saved proof afterward. The photo is private to those
   participants.
6. From the seller dashboard, pause the driver after the delivery is complete.
   Trying to pause a driver with an active delivery should be rejected.

The courier workflow is a manual, in-app process; it does not connect to a
carrier, generate an airway bill, schedule a pickup, or provide live GPS
tracking. COD confirmation records that the courier says cash was collected;
it does not implement a seller wallet, escrow custody, cash remittance, or
payout settlement. Boutique pickup remains available as a separate fulfillment
option.

### Live auctions, listing edits, and seller search

Apply the live auction integrity and listing edits migration above after the
courier migration. Bid writes must go through the `place_bid` database
function; direct client writes are revoked. The function locks the auction
listing while validating a bid, so simultaneous bids are checked in sequence.
The anonymous live bid feed intentionally excludes bidder account IDs.

To test the flow in a development project:

1. Sign in as a seller and create an approved English auction. Open its detail
   page in two separate buyer accounts or browser sessions.
2. From both sessions, submit the same minimum valid bid at nearly the same
   time. One bid should succeed; the other should be rejected as out of date
   after the first bid commits. Confirm both pages update the current bid and
   bid count without a manual refresh. If Realtime is disconnected, the page
   falls back to refreshing bids every 15 seconds.
3. Sign in as the seller, open the seller dashboard, choose **Edit listing**,
   and save a change to an item with no bids or active/completed orders. It
   returns to pending review and is hidden from buyers until an administrator
   approves the updated listing. Legacy photos without complete angle metadata
   are preserved and cannot be individually edited in this form.
4. Repeat the edit on an auction that already has a bid or a product with an
   active/completed order. The database should reject the edit and the seller
   should see the error.
5. In **Admin → Listings**, search by seller display name or account ID and
   optionally select a minimum seller rating. Results show the seller and
   aggregate rating/review count alongside each matching product.

To load sample marketplace data, run [`supabase/seed_demo_data.sql`](./supabase/seed_demo_data.sql)
in the Supabase SQL Editor after applying the migrations. The script is safe to
rerun; it creates clearly labeled demo profiles, boutiques, eight product
listings, and three completed demo orders. The five unsold listings appear in
the marketplace; demo orders remain subject to the app's existing order access
policies.

### Marketplace integrity and seller tools

Apply the inventory, listing-completeness, notification, proxy-bidding,
exchange-review, and seller-analytics migrations listed above after the
existing migrations. The notification migration schedules checkout and auction
payment reminders with `pg_cron`; in-app notifications appear while the user is
signed in.

New listings require a category, condition, defect disclosure, a seller
attestation that photos show the current item, and front/back/flaw photo
metadata. The attestation is a seller declaration; it does not technically
verify that images are original or camera-captured. For eligible unshipped
cash-on-delivery orders, either party can cancel and return the item to stock.
Refunded items are restored only after the seller confirms physical receipt.

English auctions accept a private maximum bid and automatically maintain the
visible bid at the minimum level needed to lead; competing bidders cannot see
another bidder's maximum. The **Seller Dashboard** shows completed sales,
completion rate, listing inventory by status, popular sales categories, views,
completed buyers, and wishlist saves. Users can also review the other
participant after a completed barter exchange.

To exercise cancellation and returns, proxy bidding, reminders, seller
analytics, and exchange reviews, use test accounts in a development Supabase
project after applying the migrations. Refund and return confirmation are
separate actions; receiving a refund alone does not automatically restock an
item.

Signed-in buyers can revisit or clear their 50 most recently viewed listings.
Related products are ranked using category, price, condition, era, popularity,
and the buyer's wishlist/recent-view preferences. Couriers can scan the
seller's pickup QR or buyer's delivery QR; both encode the existing private
handoff code, and the courier must still explicitly confirm the handoff.

Sellers can submit a government ID, passport, or driver's license from the
seller dashboard. Documents are stored privately and accessible only to system
administrators; an administrator can permanently delete a reviewed document
without deleting the verification status. Buyers and sellers can submit
order-specific complaints from their order history, and system administrators
can review, resolve, or dismiss them. A complaint by itself does not cancel,
refund, or otherwise change the order.

Locker pickup has been retired because this project does not integrate with
physical locker hardware. Apply
[`20261123080000_retire_locker_fulfillment.sql`](./supabase/migrations/20261123080000_retire_locker_fulfillment.sql)
after the earlier migrations to disable new locker handoffs while retaining
existing database records and order history.

### Buyer trust and rewards

Sellers can rate buyers after completed orders; buyer profile pages show the
verified aggregate. Completed orders earn 1 point per ₱100 of order value.
Redeeming 100 points creates a private ₱25 voucher with a ₱50 minimum cart and
a 90-day expiry. The seller moderation queue also shows deterministic policy
keyword signals as prompts for human review; these signals never reject a
listing automatically.

### What the Thrift Crawl Planner is for

The planner is a separate, optional tool for mapping an in-person shopping trip
between boutiques. Buyers can plan which shops to visit; sellers can use it as
shoppers to plan visits to other boutiques. Add at least two boutiques, choose
walking, driving, motorbike, or jeepney travel, set a departure time, review the
estimated arrival times and operating-hours alerts, and sign in to save it.
Sellers manage weekly boutique hours from the Sell page. Use **Use my location**
to include your current position as the route origin; the planner will select
the nearest chosen boutique as the first stop. To use Google Maps Routes for
street routing and automatic stop-order optimization, enable the Routes API in
Google Cloud, configure billing, and set `GOOGLE_MAPS_API_KEY` as a
`thrift-crawl` Supabase Edge Function secret (never as a `VITE_` variable).
For example, set it with `npx supabase secrets set GOOGLE_MAPS_API_KEY=your-key`
and redeploy the `thrift-crawl` function. Restrict the key to the Routes API.
The provider reorders intermediate stops
based on route efficiency and returns street geometry and leg estimates; Google
charges waypoint optimization at the Compute Routes Pro rate. Without this
secret, the planner uses Valhalla routing backed by OpenStreetMap in the
existing stop order. It defaults to the public Valhalla endpoint; operators can
set `VALHALLA_API_URL` on the `thrift-crawl` Edge Function to use another
compatible endpoint, such as `https://your-host/route`.
For production traffic, prefer an operator-managed endpoint over the public
community service. A configured Google API error is shown instead of silently
switching providers. Live traffic is not included; jeepney travel time is
approximate and does not represent an official jeepney route. If routing is
unavailable, the planner hides the route line and labels its local fallback
estimates rather than drawing a misleading straight line.
**Get directions there** opens Google Maps for turn-by-turn routing to the first
stop and shares your selected current coordinates with Google Maps. Your current
location is not stored in a saved itinerary. The planner does not plan a seller's
delivery route or change listing or order status.

### Trust, ratings, auctions, and messages

The latest marketplace trust migration adds seller-only realtime bidder details
and anonymized public bid labels, private image evidence for general violation
reports, and seller ratings that can only be submitted after the buyer
completes a verified order. Buyers can start listing-specific conversations;
participants receive new messages over Supabase Realtime. Both the chat UI and
the database reject external payment links, phone numbers, and off-escrow
settlement attempts. Apply the migration before deploying the frontend and
redeploy the `thrift-crawl` Edge Function when its ETA handler changes.

Create accounts through the app's Sign Up page. After applying the content
moderator migration, bootstrap the first system administrator by setting that
account's `profiles.role` to `admin` in the Supabase SQL Editor. System
administrators can assign buyer, seller, moderator, and administrator roles
from **Admin → Account Roles**; they cannot change their own role. Content
moderators can review listings and content reports, document decisions, and
escalate sensitive reports. Refunds, sanctions, and account-role changes remain
system-administrator actions. Sellers can choose English auctions, where
buyers place ascending bids, or Dutch auctions, where the price descends until
a buyer claims the item.
English auctions are settled automatically after their end time. The highest
eligible bid (including the reserve-price check; ties go to the earliest bid)
becomes a payment-pending order. The winner must pay through Stripe Checkout
within 24 hours. Dutch-auction claims use the same payment deadline. Unpaid orders
expire automatically and the listing returns to draft so the seller can relist
it. Pending barter offers expire after 72 hours by default. These intervals are
configurable in `public.marketplace_automation_settings`. Bids are binding:
bidders cannot withdraw them, and an English auction can
only be cancelled before its first bid; a Dutch auction can be cancelled before
it is claimed. Auctions ending without an eligible winner return to draft.
Settled auctions must be relisted as new listings. The settlement and marketplace
expiration jobs run every minute using Supabase's `pg_cron` extension. Deploy the
updated `stripe-checkout` and `stripe-webhook` Edge Functions and schedule the
Stripe cleanup job described above so expired payment sessions are checked
before unpaid auction orders are released.

Apply the
[`vision and marketplace expiration migration`](./supabase/migrations/20261208190000_vision_product_attributes_and_marketplace_expiration.sql),
then configure at least one photo-moderation provider as a Supabase Edge Function
secret (never add these server-side keys to the Vite `.env`), and deploy the
updated `identify-product-vision` Edge Function:

```sh
npx supabase secrets set GOOGLE_CLOUD_VISION_API_KEY=<google-vision-api-key> --project-ref <project-ref>
# Optional fallback provider:
npx supabase secrets set GROQ_API_KEY=<groq-api-key> --project-ref <project-ref>
npx supabase functions deploy identify-product-vision --project-ref <project-ref>
```

Enable the Google Cloud Vision API for its key. At least one provider secret
must be configured; otherwise the function returns `MODERATION_UNAVAILABLE`
and the Add Product form remains blocked until a verified scan succeeds.
The Front-photo check reports one of seven policy categories: weapons and
explosives (including pyrotechnics, airsoft/BB guns, and defensive sprays);
drugs, paraphernalia, vape refills, hookah, and tobacco; sensitive identity or
financial documents and restricted police insignia; alcohol and age-restricted
goods; prescription/controlled medicines and hazardous materials; protected
wildlife products and cultural/archaeological artifacts; or explicit and
violent content. Counterfeit, stolen, recalled, and unlawful-provenance claims
are not determined from appearance alone and require human review. Apparel-context
labels such as camouflage, cargo pants, jackets, watches, and belts require a
prohibited label/object score of at least 0.78 to avoid false positives.

Product photo suggestions now include the standardized Era and Material
when the detected labels/entities provide enough evidence; sellers can
change either value before saving. The migration schedules a single
per-minute `pg_cron` job for stale barter offers and unpaid auction orders.
Adjust the defaults (72 hours for barter offers and 24 hours for unpaid
orders) in `public.marketplace_automation_settings`; updates also
recalculate existing pending deadlines. For example:

```sql
UPDATE public.marketplace_automation_settings
SET barter_offer_expiry_hours = 72,
    unpaid_order_expiry_hours = 24
WHERE id IS TRUE;
```

The account recovery migration adds password reset links and three
administrator-managed states: active, restricted, and suspended. Restricted
accounts can still buy and message but cannot sell, bid, claim Dutch auctions,
or make barter offers; suspended accounts cannot start new marketplace
actions. Existing orders remain accessible. Time-limited restrictions expire
automatically, and account decisions are recorded in the administrator audit
log.

Content moderators can issue documented warnings, request listing corrections,
temporarily hide approved listings for up to 30 days, restore hidden listings,
and classify general reports by priority. Temporary hides automatically expire.
Each action is available in the moderation workspace and recorded in its
moderator history.

The **Admin → Overview** section summarizes accounts, listings, auctions,
orders, barter, and open reports. **Audit History** combines administrator
decisions with inventory and order/payment events. Existing listings and orders
are recorded as baseline snapshots when the audit migration is applied; later
changes are captured automatically.

For barter, sellers enable **Accept barter offers** on a fixed-price listing.
Another seller can offer one of their own barter-enabled listings; offers have
a 72-hour response window and do not reserve items while pending. Acceptance
atomically reserves both listings. Each seller arranges the handover with the
other and confirms receipt in **My Trades**; both confirmations complete the
exchange and mark the listings as exchanged. Active accepted trade locks block
checkout, bids, and listing removal until both parties confirm.

The Privacy Notice and Terms of Use contain marked legal-business and contact
placeholders. Replace them with verified details and have the notices reviewed
for your business before making the marketplace publicly available.
