# NMH Brand Ledger

Tracks Not My Home's brand finances separately from your personal/client work:
balance, income (including auto-logged product sales), expenses by category
(production, marketing, model fees, shipping, etc.), and a full product/inventory
tracker — cost at sample/10/20/50 unit quantities, sale price, stock on hand,
and units sold.

Built with **Vite + React**, data stored in **Supabase** (free tier), deployable
free on **Vercel**. Runs completely separately from your personal finance app —
different login session, different database table — so the two never mix.

---

## 1. Create your Supabase project (5 min)

You can either reuse the **same Supabase project** you set up for your personal
finance app (recommended — one less thing to manage, and this uses a separate
table so the data never mixes), or create a brand new project. Either way:

### Create the data table

In Supabase → **SQL Editor** → **New query**, paste and run:

```sql
create table brand_data (
  user_id uuid references auth.users(id) on delete cascade primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz default now()
);

alter table brand_data enable row level security;

create policy "Users can view own brand data"
  on brand_data for select
  using (auth.uid() = user_id);

create policy "Users can insert own brand data"
  on brand_data for insert
  with check (auth.uid() = user_id);

create policy "Users can update own brand data"
  on brand_data for update
  using (auth.uid() = user_id);
```

This is a separate table (`brand_data`) from the personal app's `finance_data`
table, so even if you reuse the same Supabase project, the two apps' data stays
completely independent.

### Email sign-in

Same as the personal app: **Authentication → Providers → Email** should already
be on by default. Passwordless magic-link sign-in.

**Important for local dev:** go to **Authentication → URL Configuration** and
add `http://localhost:5173` to **Redirect URLs**. If you're running both apps
locally on the same port at different times, this covers both.

### Get your API keys

**Project Settings → API** → copy your **Project URL** and **anon public** key.
(If you reused the same Supabase project as your personal app, these are the
exact same keys — just paste them into this project's `.env` too.)

---

## 2. Run it locally

```bash
cd nmh-brand-tracker
npm install
cp .env.example .env
```

Fill in `.env`:

```
VITE_SUPABASE_URL=https://xxxxx.supabase.co
VITE_SUPABASE_ANON_KEY=eyJ...
```

Then:

```bash
npm run dev
```

Sign in with your email (same magic-link flow). Your brand data now lives in
Supabase under the `brand_data` table.

---

## 3. Deploy for free (Vercel)

1. Push this folder to its **own** GitHub repo (separate from the personal app):
   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/<you>/nmh-brand-tracker.git
   git push -u origin main
   ```
2. [vercel.com](https://vercel.com) → **Add New → Project** → import this repo.
3. Add environment variables before deploying:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. **Deploy.** You'll get a separate URL from your personal app, e.g.
   `nmh-brand-ledger.vercel.app`.

### Finish auth setup

Supabase → **Authentication → URL Configuration** → add your new Vercel URL to
**Redirect URLs**. If you're using the *same* Supabase project as your personal
app, just add this second URL alongside the first one already there — both
apps' redirect URLs can coexist.

---

## How the numbers connect

- **Logging a sale** on a product (Products tab) automatically creates a "paid"
  income entry for that revenue, and reduces stock on hand while increasing
  units sold — so the dashboard, income log, and inventory all stay in sync
  from one action.
- **Cost tiers** (sample / 10 / 20 / 50) let you see margin at both your worst
  case (buying or sampling one unit) and your best case (ordering in bulk) —
  shown per product.
- **Expense categories** (Production, Marketing & ads, Model / talent, Shipping,
  Packaging, Platform & fees, Other) feed the cost-breakdown chart on the
  dashboard, so you can see at a glance where the money's actually going.
- **Balance** is manual (like the personal app) — type in your actual account
  balance and the app projects forward based on what's pending, rather than
  guessing at your real bank balance.

## Notes

- Free tier limits, backups, and cost caveats are the same as the personal
  app — see that project's README for details. Both stay free at personal-use
  scale.
