import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  Wallet, Package, ArrowDownCircle, ArrowUpCircle, Plus, Trash2, Check,
  AlertCircle, Pencil, X, Send, Repeat, LayoutGrid, LogOut, PackagePlus,
  ShoppingBag, TrendingUp, ImagePlus, Loader2, Tags, Ruler, FlaskConical,
} from "lucide-react";
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Legend,
  PieChart, Pie, Cell,
} from "recharts";
import { supabase } from "./supabaseClient";

/* ---------------------------------------------------------------------- */
/* Utilities                                                               */
/* ---------------------------------------------------------------------- */

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const todayISO = () => new Date().toISOString().slice(0, 10);

const fmtGBP = (n) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(
    Number.isFinite(n) ? n : 0
  );
const fmtGBP2 = (n) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 2 }).format(
    Number.isFinite(n) ? n : 0
  );

const fmtDate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};
const fmtDateShort = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};
const daysUntil = (iso) => {
  if (!iso) return Infinity;
  const d = new Date(iso + "T00:00:00");
  const t = new Date(todayISO() + "T00:00:00");
  return Math.round((d - t) / 86400000);
};

const addInterval = (dateStr, frequency) => {
  const d = new Date(dateStr + "T00:00:00");
  switch (frequency) {
    case "weekly": d.setDate(d.getDate() + 7); break;
    case "fortnightly": d.setDate(d.getDate() + 14); break;
    case "monthly": d.setMonth(d.getMonth() + 1); break;
    case "quarterly": d.setMonth(d.getMonth() + 3); break;
    case "yearly": d.setFullYear(d.getFullYear() + 1); break;
    default: d.setMonth(d.getMonth() + 1);
  }
  return d.toISOString().slice(0, 10);
};

const isOverdue = (item) => item.status !== "paid" && item.dueDate && item.dueDate < todayISO();

const FREQ_LABEL = { weekly: "Weekly", fortnightly: "Fortnightly", monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly" };

const EXPENSE_CATEGORIES = ["Production", "Sampling", "Marketing & ads", "Model / talent", "Shipping", "Packaging", "Platform & fees", "Other"];

const CATEGORY_COLORS = {
  "Production": "#8A6D3B",
  "Sampling": "#C9A15E",
  "Marketing & ads": "#B5562F",
  "Model / talent": "#6B7A4F",
  "Shipping": "#4E6E81",
  "Packaging": "#9C8A5E",
  "Platform & fees": "#7A5C7E",
  "Other": "#9A9186",
};

const emptyData = () => ({
  balance: 0,
  balanceUpdated: todayISO(),
  products: [],
  income: [],
  expenses: [],
  fxRate: null,
  fxRateUpdated: null,
  categories: [],
});

/* Best available per-unit cost for a product, given current stock context */
function bestCost(p) {
  return Number(p.cost50 || p.cost20 || p.cost10 || p.sampleCost) || 0;
}
function worstCost(p) {
  return Number(p.sampleCost || p.cost10 || p.cost20 || p.cost50) || 0;
}

/* ---------------------------------------------------------------------- */
/* Supabase load / save                                                    */
/* ---------------------------------------------------------------------- */

async function loadRemoteData(userId) {
  const { data, error } = await supabase.from("brand_data").select("data").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data?.data ?? null;
}
async function saveRemoteData(userId, payload) {
  const { error } = await supabase
    .from("brand_data")
    .upsert({ user_id: userId, data: payload, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) throw error;
}

const IMAGE_BUCKET = "product-images";

async function uploadProductImage(userId, file) {
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
  const path = `${userId}/${uid()}.${ext}`;
  const { error } = await supabase.storage.from(IMAGE_BUCKET).upload(path, file, { upsert: false });
  if (error) throw error;
  const { data } = supabase.storage.from(IMAGE_BUCKET).getPublicUrl(path);
  return { path, url: data.publicUrl };
}

async function deleteProductImage(path) {
  try {
    await supabase.storage.from(IMAGE_BUCKET).remove([path]);
  } catch (e) {
    console.error("Image delete failed", e);
  }
}

/* FX rate lookup via our own /api/fx-rate serverless function — this avoids
   depending on the third-party API's CORS headers, since the browser only
   ever talks to our own domain. */
async function fetchFxRate() {
  const res = await fetch("/api/fx-rate");
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json())?.error || ""; } catch (e) {}
    throw new Error(detail || `FX lookup failed (${res.status})`);
  }
  const json = await res.json();
  if (!json?.rate) throw new Error("No rate in response");
  return json.rate;
}

/* ---------------------------------------------------------------------- */
/* Root                                                                     */
/* ---------------------------------------------------------------------- */

export default function BrandTracker({ session }) {
  const userId = session.user.id;
  const [data, setData] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [tab, setTab] = useState("overview");
  const saveTimer = useRef(null);

  useEffect(() => {
    (async () => {
      try {
        const remote = await loadRemoteData(userId);
        setData(remote ? { ...emptyData(), ...remote } : emptyData());
      } catch (e) {
        console.error(e);
        setData(emptyData());
      } finally {
        setLoaded(true);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(() => {
    if (!loaded || !data) return;
    const staleMs = 12 * 60 * 60 * 1000; // 12 hours
    const isStale = !data.fxRateUpdated || Date.now() - new Date(data.fxRateUpdated).getTime() > staleMs;
    if (!isStale) return;
    (async () => {
      try {
        const rate = await fetchFxRate();
        setData((d) => ({ ...d, fxRate: rate, fxRateUpdated: new Date().toISOString() }));
      } catch (e) {
        console.error("FX fetch failed", e);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  useEffect(() => {
    if (!loaded || !data) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      try {
        await saveRemoteData(userId, data);
        setSaveError("");
      } catch (e) {
        console.error(e);
        setSaveError("Couldn't save — check your connection.");
      }
    }, 600);
    return () => clearTimeout(saveTimer.current);
  }, [data, loaded, userId]);

  if (!loaded || !data) {
    return (
      <div style={styles.loadingWrap}>
        <Fonts />
        <div style={styles.loadingCard}>
          <Package size={22} style={{ opacity: 0.5 }} />
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, letterSpacing: 0.4 }}>OPENING STOCKROOM…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="nmh-app" style={styles.app}>
      <Fonts />
      <Sidebar tab={tab} setTab={setTab} onReset={() => resetAll(userId, setData)} email={session.user.email} />
      <main style={styles.main}>
        <TopBar saveError={saveError} />
        <div style={styles.content}>
          {tab === "overview" && <Overview data={data} setData={setData} />}
          {tab === "products" && <Products data={data} setData={setData} userId={userId} />}
          {tab === "categories" && <Categories data={data} setData={setData} />}
          {tab === "income" && <Ledger kind="income" data={data} setData={setData} />}
          {tab === "expenses" && <Ledger kind="expenses" data={data} setData={setData} />}
        </div>
      </main>
    </div>
  );
}

async function resetAll(userId, setData) {
  if (!window.confirm("Reset all brand data? This can't be undone.")) return;
  try { await saveRemoteData(userId, emptyData()); } catch (e) { console.error(e); }
  setData(emptyData());
}

/* ---------------------------------------------------------------------- */
/* Fonts / tokens                                                          */
/* ---------------------------------------------------------------------- */

function Fonts() {
  return (
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600;9..144,700&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500;600&display=swap');

      .nmh-app {
        --paper: #F4F0E9;
        --paper-raised: #FFFDF9;
        --ink: #241F1A;
        --ink-soft: #6B6053;
        --line: #E3D9C9;
        --charcoal: #1E1B18;
        --amber: #B5822E;
        --amber-soft: #F1E1BE;
        --rust: #A6432E;
        --rust-soft: #F0DAD2;
        --olive: #6B7A4F;
        --olive-soft: #E2E7D6;
        --font-display: 'Fraunces', serif;
        --font-body: 'IBM Plex Sans', sans-serif;
        --font-mono: 'IBM Plex Mono', monospace;
      }
      .nmh-app * { box-sizing: border-box; }
      .nmh-btn { cursor: pointer; transition: all .15s ease; }
      .nmh-btn:hover { transform: translateY(-1px); }
      .nmh-btn:active { transform: translateY(0); }
      .nmh-row:hover { background: var(--paper); }
      input:focus, select:focus, textarea:focus { outline: 2px solid var(--charcoal); outline-offset: 1px; }
    `}</style>
  );
}

/* ---------------------------------------------------------------------- */
/* Layout                                                                   */
/* ---------------------------------------------------------------------- */

function Sidebar({ tab, setTab, onReset, email }) {
  const items = [
    { id: "overview", label: "Overview", icon: LayoutGrid },
    { id: "products", label: "Products", icon: Package },
    { id: "categories", label: "Categories", icon: Tags },
    { id: "income", label: "Income", icon: ArrowDownCircle },
    { id: "expenses", label: "Expenses", icon: ArrowUpCircle },
  ];
  return (
    <aside style={styles.sidebar}>
      <div style={styles.brandMark}>
        <div style={styles.brandGlyph}>N</div>
        <div>
          <div style={{ fontFamily: "var(--font-display)", fontSize: 17, fontWeight: 600, color: "#F4F0E9" }}>NMH</div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: 1, color: "#B7AA92" }}>BRAND LEDGER</div>
        </div>
      </div>

      <nav style={{ marginTop: 28, display: "flex", flexDirection: "column", gap: 2 }}>
        {items.map((it) => {
          const Icon = it.icon;
          const active = tab === it.id;
          return (
            <button
              key={it.id} onClick={() => setTab(it.id)} className="nmh-btn"
              style={{
                ...styles.navItem,
                background: active ? "rgba(255,255,255,0.08)" : "transparent",
                color: active ? "#F4F0E9" : "#A79B85",
                fontWeight: active ? 600 : 400,
                borderLeft: active ? "2px solid #D8A14C" : "2px solid transparent",
              }}
            >
              <Icon size={16} />
              {it.label}
            </button>
          );
        })}
      </nav>

      <div style={{ marginTop: "auto", paddingTop: 20 }}>
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "#B7AA92", marginBottom: 8, wordBreak: "break-all" }}>{email}</div>
        <button className="nmh-btn" onClick={onReset} style={styles.resetBtn}>Reset all data</button>
        <button className="nmh-btn" onClick={() => supabase.auth.signOut()} style={{ ...styles.resetBtn, marginTop: 8, display: "flex", alignItems: "center", gap: 6, justifyContent: "center" }}>
          <LogOut size={12} /> Sign out
        </button>
      </div>
    </aside>
  );
}

function TopBar({ saveError }) {
  return (
    <div style={styles.topbar}>
      <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-soft)" }}>Not My Home — brand finances</div>
      <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: saveError ? "var(--rust)" : "var(--ink-soft)" }}>
        {saveError || new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Overview                                                                 */
/* ---------------------------------------------------------------------- */

function Overview({ data, setData }) {
  const income = data.income;
  const expenses = data.expenses;
  const sum = (arr) => arr.reduce((s, i) => s + (Number(i.amount) || 0), 0);

  const within = (item, days) => item.dueDate && daysUntil(item.dueDate) <= days;
  const upcoming30Income = income.filter((i) => i.status !== "paid" && within(i, 30));
  const upcoming30Expenses = expenses.filter((e) => e.status !== "paid" && within(e, 30));
  const expectedIncome30 = sum(upcoming30Income);
  const expectedExpenses30 = sum(upcoming30Expenses);
  const net30 = expectedIncome30 - expectedExpenses30;
  const projected = (Number(data.balance) || 0) + net30;

  const overdueItems = [...income, ...expenses].filter(isOverdue);

  const upcomingCombined = [...income, ...expenses]
    .filter((i) => i.status !== "paid" && i.dueDate)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, 6);

  const chartData = useMemo(() => buildMonthly(income, expenses), [data]);

  const totalStock = data.products.reduce((s, p) => s + (Number(p.stock) || 0), 0);
  const totalSold = data.products.reduce((s, p) => s + (Number(p.sold) || 0), 0);
  const stockValue = data.products.reduce((s, p) => s + (Number(p.stock) || 0) * bestCost(p), 0);
  const allTimeRevenue = data.products.reduce((s, p) => s + (Number(p.sold) || 0) * (Number(p.salePrice) || 0), 0);

  const categoryBreakdown = useMemo(() => {
    const map = {};
    expenses.forEach((e) => {
      const cat = e.category || "Other";
      map[cat] = (map[cat] || 0) + (Number(e.amount) || 0);
    });
    return Object.entries(map).map(([name, value]) => ({ name, value })).filter((d) => d.value > 0);
  }, [expenses]);

  const topProducts = data.products
    .map((p) => ({ ...p, revenue: (Number(p.sold) || 0) * (Number(p.salePrice) || 0) }))
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 5);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <LedgerTape data={data} setData={setData} projected={projected} net30={net30} />

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 14 }}>
        <StatCard icon={ArrowDownCircle} label="Expected income · 30 days" value={fmtGBP(expectedIncome30)} sub={`${upcoming30Income.length} item${upcoming30Income.length === 1 ? "" : "s"}`} tone="olive" />
        <StatCard icon={ArrowUpCircle} label="Expected expenses · 30 days" value={fmtGBP(expectedExpenses30)} sub={`${upcoming30Expenses.length} item${upcoming30Expenses.length === 1 ? "" : "s"}`} tone="rust" />
        <StatCard icon={net30 >= 0 ? ArrowDownCircle : ArrowUpCircle} label="Net · 30 days" value={(net30 >= 0 ? "+" : "") + fmtGBP(net30)} sub="income minus expenses" tone={net30 >= 0 ? "olive" : "rust"} />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14 }}>
        <StatCard icon={Package} label="Units in stock" value={totalStock} sub={`~${fmtGBP(stockValue)} tied up`} tone="amber" />
        <StatCard icon={ShoppingBag} label="Units sold, all-time" value={totalSold} sub={`${data.products.length} product${data.products.length === 1 ? "" : "s"} listed`} tone="olive" />
        <StatCard icon={TrendingUp} label="All-time revenue" value={fmtGBP(allTimeRevenue)} sub="from logged sales" tone="olive" />
        <StatCard icon={AlertCircle} label="Overdue items" value={overdueItems.length} sub={overdueItems.length ? "needs attention" : "all clear"} tone={overdueItems.length ? "rust" : "olive"} />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 14 }}>
        <div style={{ ...styles.card, padding: "18px 20px 8px" }}>
          <div style={styles.cardHeader}>Income vs expenses — next 6 months</div>
          <div style={{ width: "100%", height: 220 }}>
            <ResponsiveContainer>
              <BarChart data={chartData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#EAE2D3" vertical={false} />
                <XAxis dataKey="label" tick={{ fontFamily: "IBM Plex Mono", fontSize: 11, fill: "#6B6053" }} axisLine={{ stroke: "#E3D9C9" }} tickLine={false} />
                <YAxis tick={{ fontFamily: "IBM Plex Mono", fontSize: 10, fill: "#6B6053" }} axisLine={false} tickLine={false} width={46} />
                <Tooltip formatter={(v) => fmtGBP(v)} contentStyle={{ fontFamily: "IBM Plex Sans", fontSize: 12, borderRadius: 8, border: "1px solid #E3D9C9" }} />
                <Legend wrapperStyle={{ fontFamily: "IBM Plex Sans", fontSize: 12 }} />
                <Bar dataKey="income" name="Income" fill="var(--olive)" radius={[3, 3, 0, 0]} />
                <Bar dataKey="expenses" name="Expenses" fill="var(--rust)" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div style={{ ...styles.card, padding: "18px 20px" }}>
          <div style={styles.cardHeader}>Cost breakdown by category</div>
          {categoryBreakdown.length === 0 ? (
            <EmptyRow text="No expenses logged yet." />
          ) : (
            <div style={{ width: "100%", height: 190 }}>
              <ResponsiveContainer>
                <PieChart>
                  <Pie data={categoryBreakdown} dataKey="value" nameKey="name" innerRadius={40} outerRadius={70} paddingAngle={2}>
                    {categoryBreakdown.map((entry, i) => <Cell key={i} fill={CATEGORY_COLORS[entry.name] || "#9A9186"} />)}
                  </Pie>
                  <Tooltip formatter={(v) => fmtGBP(v)} contentStyle={{ fontFamily: "IBM Plex Sans", fontSize: 12, borderRadius: 8, border: "1px solid #E3D9C9" }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
            {categoryBreakdown.map((c) => (
              <span key={c.name} style={{ fontSize: 10.5, fontFamily: "var(--font-mono)", display: "flex", alignItems: "center", gap: 4, color: "var(--ink-soft)" }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: CATEGORY_COLORS[c.name] || "#9A9186", display: "inline-block" }} />
                {c.name}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
        <div style={styles.card}>
          <div style={styles.cardHeader}>Upcoming</div>
          {upcomingCombined.length === 0 && <EmptyRow text="Nothing due. You're clear." />}
          {upcomingCombined.map((item) => (
            <div key={item.id} style={styles.miniRow}>
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 500 }}>{item.description || "Untitled"}</div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--ink-soft)" }}>
                  {fmtDateShort(item.dueDate)} · {isOverdue(item) ? "overdue" : `in ${Math.max(daysUntil(item.dueDate), 0)}d`}
                </div>
              </div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 13.5 }}>{fmtGBP(item.amount)}</div>
            </div>
          ))}
        </div>

        <div style={styles.card}>
          <div style={styles.cardHeader}>Top products by revenue</div>
          {topProducts.length === 0 && <EmptyRow text="No products logged yet." />}
          {topProducts.map((p) => (
            <div key={p.id} style={styles.miniRow}>
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 500 }}>{p.name}</div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--ink-soft)" }}>{p.sold || 0} sold</div>
              </div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 13.5 }}>{fmtGBP(p.revenue)}</div>
            </div>
          ))}
        </div>
      </div>

      {overdueItems.length > 0 && (
        <div style={{ ...styles.card, borderColor: "var(--rust)", background: "var(--rust-soft)" }}>
          <div style={{ ...styles.cardHeader, color: "var(--rust)" }}>
            <AlertCircle size={14} style={{ marginRight: 6, marginBottom: -2 }} />
            {overdueItems.length} overdue item{overdueItems.length === 1 ? "" : "s"}
          </div>
          {overdueItems.slice(0, 5).map((item) => (
            <div key={item.id} style={styles.miniRow}>
              <span style={{ fontSize: 13 }}>{item.description}</span>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12.5 }}>{fmtGBP(item.amount)} · was due {fmtDateShort(item.dueDate)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function buildMonthly(income, expenses) {
  const months = [];
  const base = new Date();
  base.setDate(1);
  for (let i = 0; i < 6; i++) {
    const d = new Date(base.getFullYear(), base.getMonth() + i, 1);
    months.push({ key: `${d.getFullYear()}-${d.getMonth()}`, label: d.toLocaleDateString("en-GB", { month: "short" }), income: 0, expenses: 0 });
  }
  const bucket = (arr, field) => {
    arr.forEach((item) => {
      if (!item.dueDate) return;
      const d = new Date(item.dueDate + "T00:00:00");
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      const m = months.find((mm) => mm.key === key);
      if (m) m[field] += Number(item.amount) || 0;
    });
  };
  bucket(income, "income");
  bucket(expenses, "expenses");
  return months;
}

function LedgerTape({ data, setData, projected, net30 }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(data.balance);

  const save = () => {
    setData((d) => ({ ...d, balance: Number(val) || 0, balanceUpdated: todayISO() }));
    setEditing(false);
  };

  return (
    <div style={{ ...styles.tape, borderColor: "var(--charcoal)" }}>
      <div style={styles.tapePerforation} />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 20 }}>
        <div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 1.2, color: "var(--ink-soft)", textTransform: "uppercase" }}>
            NMH balance · updated {fmtDateShort(data.balanceUpdated)}
          </div>
          {!editing ? (
            <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginTop: 4 }}>
              <div style={{ fontFamily: "var(--font-display)", fontSize: 44, fontWeight: 600, color: "var(--ink)", lineHeight: 1 }}>{fmtGBP(data.balance)}</div>
              <button className="nmh-btn" onClick={() => { setVal(data.balance); setEditing(true); }} style={styles.iconGhost}><Pencil size={14} /></button>
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
              <input autoFocus type="number" value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} style={{ ...styles.input, fontFamily: "var(--font-mono)", fontSize: 20, width: 160 }} />
              <button className="nmh-btn" onClick={save} style={styles.iconGhost}><Check size={16} /></button>
              <button className="nmh-btn" onClick={() => setEditing(false)} style={styles.iconGhost}><X size={16} /></button>
            </div>
          )}
        </div>
        <div style={{ textAlign: "right" }}>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 1.2, color: "var(--ink-soft)", textTransform: "uppercase" }}>Projected in 30 days</div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 24, marginTop: 4, color: net30 >= 0 ? "var(--olive)" : "var(--rust)" }}>{fmtGBP(projected)}</div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--ink-soft)" }}>{net30 >= 0 ? "▲" : "▼"} {fmtGBP(Math.abs(net30))} net</div>
        </div>
      </div>
    </div>
  );
}

function StatCard({ icon: Icon, label, value, sub, tone }) {
  const color = { olive: "var(--olive)", rust: "var(--rust)", amber: "var(--amber)" }[tone] || "var(--ink-soft)";
  return (
    <div style={styles.card}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, color }}>
        <Icon size={15} />
        <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, letterSpacing: 0.8, textTransform: "uppercase", color: "var(--ink-soft)" }}>{label}</span>
      </div>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 24, fontWeight: 600, marginTop: 6 }}>{value}</div>
      <div style={{ fontSize: 12, color: "var(--ink-soft)", marginTop: 2 }}>{sub}</div>
    </div>
  );
}

function EmptyRow({ text }) {
  return <div style={{ padding: "14px 0", fontSize: 13, color: "var(--ink-soft)", fontStyle: "italic" }}>{text}</div>;
}

/* Sum of a stockBySize object, used to keep product.stock in sync as the canonical total */
function sumSizes(obj) {
  return Object.values(obj || {}).reduce((a, b) => a + (Number(b) || 0), 0);
}

function FilterPill({ label, active, onClick }) {
  return (
    <button
      className="nmh-btn"
      onClick={onClick}
      style={{
        fontSize: 12.5, fontFamily: "var(--font-body)", padding: "6px 12px", borderRadius: 20,
        border: "1px solid var(--line)", background: active ? "var(--charcoal)" : "var(--paper-raised)",
        color: active ? "#fff" : "var(--ink-soft)",
      }}
    >
      {label}
    </button>
  );
}

function SizeGuideTable({ category }) {
  const sizes = category?.sizes || [];
  const fields = category?.measurementFields || [];
  if (!sizes.length || !fields.length) {
    return <EmptyRow text="No size guide set up for this category yet." />;
  }
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={styles.sizeTable}>
        <thead>
          <tr>
            <th style={styles.sizeTh}>Size</th>
            {fields.map((f) => <th key={f.id} style={styles.sizeTh}>{f.label}{f.unit ? ` (${f.unit})` : ""}</th>)}
          </tr>
        </thead>
        <tbody>
          {sizes.map((s) => (
            <tr key={s}>
              <td style={{ ...styles.sizeTd, fontWeight: 600 }}>{s}</td>
              {fields.map((f) => (
                <td key={f.id} style={styles.sizeTd}>{category.sizeGuide?.[s]?.[f.id] ?? "—"}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Categories + size guides                                                */
/* ---------------------------------------------------------------------- */

function Categories({ data, setData }) {
  const [form, setForm] = useState(null);
  const [expanded, setExpanded] = useState(null);

  const addOrUpdate = (category) => {
    setData((d) => {
      const exists = d.categories.some((c) => c.id === category.id);
      return { ...d, categories: exists ? d.categories.map((c) => (c.id === category.id ? category : c)) : [...d.categories, category] };
    });
    setForm(null);
  };

  const remove = (id) => {
    if (!window.confirm("Delete this category? Products assigned to it will become uncategorised (their stock and size guide links will be cleared).")) return;
    setData((d) => ({
      ...d,
      categories: d.categories.filter((c) => c.id !== id),
      products: d.products.map((p) => (p.categoryId === id ? { ...p, categoryId: null, stockBySize: null, soldBySize: null } : p)),
    }));
  };

  return (
    <div>
      <SectionHeader
        title="Categories"
        sub="Product categories, sizes, and size guides"
        action={<button className="nmh-btn" style={styles.primaryBtn} onClick={() => setForm({})}><Plus size={14} /> Add category</button>}
      />

      {form && <CategoryForm initial={form} onSave={addOrUpdate} onCancel={() => setForm(null)} />}

      {data.categories.length === 0 && !form && (
        <div style={styles.card}><EmptyRow text="No categories yet. Add one (e.g. Hoodie, Zip-up, Shorts) to organise products and set up size guides." /></div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 14 }}>
        {data.categories.map((c) => {
          const productCount = data.products.filter((p) => p.categoryId === c.id).length;
          const isExpanded = expanded === c.id;
          return (
            <div key={c.id} style={styles.card}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 10 }}>
                <div>
                  <div style={{ fontFamily: "var(--font-display)", fontSize: 18, fontWeight: 600 }}>{c.name}</div>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-soft)", marginTop: 2 }}>
                    {(c.sizes || []).join(" · ") || "No sizes set"} · {productCount} product{productCount === 1 ? "" : "s"}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button className="nmh-btn" style={styles.secondaryBtnSm} onClick={() => setExpanded(isExpanded ? null : c.id)}>
                    <Ruler size={13} /> {isExpanded ? "Hide size guide" : "Size guide"}
                  </button>
                  <button className="nmh-btn" style={styles.iconGhost} onClick={() => setForm(c)}><Pencil size={14} /></button>
                  <button className="nmh-btn" style={styles.iconGhost} onClick={() => remove(c.id)}><Trash2 size={14} /></button>
                </div>
              </div>
              {isExpanded && (
                <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
                  <SizeGuideTable category={c} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CategoryForm({ initial, onSave, onCancel }) {
  const [name, setName] = useState(initial.name || "");
  const [sizesText, setSizesText] = useState((initial.sizes || []).join(", "));
  const [fields, setFields] = useState(initial.measurementFields || []);
  const [sizeGuide, setSizeGuide] = useState(initial.sizeGuide || {});
  const [newFieldLabel, setNewFieldLabel] = useState("");
  const [newFieldUnit, setNewFieldUnit] = useState("cm");

  const sizes = sizesText.split(",").map((s) => s.trim()).filter(Boolean);

  const addField = () => {
    if (!newFieldLabel.trim()) return;
    setFields((f) => [...f, { id: uid(), label: newFieldLabel.trim(), unit: newFieldUnit.trim() }]);
    setNewFieldLabel("");
  };

  const removeField = (id) => {
    setFields((f) => f.filter((x) => x.id !== id));
    setSizeGuide((sg) => {
      const next = {};
      Object.keys(sg).forEach((size) => {
        const { [id]: _drop, ...rest } = sg[size] || {};
        next[size] = rest;
      });
      return next;
    });
  };

  const setMeasurement = (size, fieldId, value) => {
    setSizeGuide((sg) => ({ ...sg, [size]: { ...(sg[size] || {}), [fieldId]: value } }));
  };

  const save = () => {
    if (!name.trim()) return;
    onSave({ id: initial.id || uid(), name: name.trim(), sizes, measurementFields: fields, sizeGuide });
  };

  return (
    <div style={{ ...styles.card, marginBottom: 14, background: "var(--paper-raised)" }}>
      <div style={styles.formGrid}>
        <Field label="Category name" span={2}>
          <input style={styles.input} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Shorts" />
        </Field>
        <Field label="Sizes (comma separated)" span={2}>
          <input style={styles.input} value={sizesText} onChange={(e) => setSizesText(e.target.value)} placeholder="e.g. S, M, L, XL" />
        </Field>
      </div>

      <div style={{ marginTop: 14 }}>
        <div style={styles.cardHeader}>Measurement fields</div>
        {fields.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
            {fields.map((f) => (
              <span key={f.id} style={{ ...styles.pill, gap: 6 }}>
                {f.label}{f.unit ? ` (${f.unit})` : ""}
                <button type="button" onClick={() => removeField(f.id)} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--rust)", padding: 0, display: "flex" }}>
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div style={{ display: "flex", gap: 8 }}>
          <input style={{ ...styles.input, flex: 1 }} placeholder="Field name, e.g. Inseam" value={newFieldLabel} onChange={(e) => setNewFieldLabel(e.target.value)} />
          <input style={{ ...styles.input, width: 90 }} placeholder="Unit" value={newFieldUnit} onChange={(e) => setNewFieldUnit(e.target.value)} />
          <button type="button" className="nmh-btn" style={styles.secondaryBtnSm} onClick={addField}><Plus size={13} /> Add field</button>
        </div>
      </div>

      {sizes.length > 0 && fields.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div style={styles.cardHeader}>Size guide values</div>
          <div style={{ overflowX: "auto" }}>
            <table style={styles.sizeTable}>
              <thead>
                <tr>
                  <th style={styles.sizeTh}>Size</th>
                  {fields.map((f) => <th key={f.id} style={styles.sizeTh}>{f.label}{f.unit ? ` (${f.unit})` : ""}</th>)}
                </tr>
              </thead>
              <tbody>
                {sizes.map((s) => (
                  <tr key={s}>
                    <td style={{ ...styles.sizeTd, fontWeight: 600 }}>{s}</td>
                    {fields.map((f) => (
                      <td key={f.id} style={styles.sizeTd}>
                        <input
                          type="number"
                          style={{ ...styles.input, width: 70, padding: "5px 7px" }}
                          value={sizeGuide[s]?.[f.id] ?? ""}
                          onChange={(e) => setMeasurement(s, f.id, e.target.value)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
        <button className="nmh-btn" style={styles.primaryBtn} onClick={save}>Save category</button>
        <button className="nmh-btn" style={styles.secondaryBtn} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function FxRateCard({ data, setData }) {
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(data.fxRate || "");
  const [error, setError] = useState("");

  const refresh = async () => {
    setRefreshing(true);
    setError("");
    try {
      const rate = await fetchFxRate();
      setData((d) => ({ ...d, fxRate: rate, fxRateUpdated: new Date().toISOString() }));
    } catch (e) {
      setError(`Couldn't fetch a live rate (${e.message || "unknown error"}) — set one manually below.`);
    } finally {
      setRefreshing(false);
    }
  };

  const saveManual = () => {
    const rate = Number(val);
    if (!rate || rate <= 0) return;
    setData((d) => ({ ...d, fxRate: rate, fxRateUpdated: new Date().toISOString() }));
    setEditing(false);
  };

  const updatedLabel = data.fxRateUpdated
    ? new Date(data.fxRateUpdated).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : "never";

  return (
    <div style={{ ...styles.card, marginBottom: 14, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
      <div>
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 0.8, textTransform: "uppercase", color: "var(--ink-soft)" }}>
          USD → GBP rate
        </div>
        {!editing ? (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 20, fontWeight: 600, marginTop: 2 }}>
            {data.fxRate ? `$1 = £${Number(data.fxRate).toFixed(4)}` : "Not set yet"}
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
            <input autoFocus type="number" step="0.0001" value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && saveManual()} style={{ ...styles.input, width: 110 }} />
            <button className="nmh-btn" style={styles.primaryBtn} onClick={saveManual}>Save</button>
            <button className="nmh-btn" style={styles.iconGhost} onClick={() => setEditing(false)}><X size={16} /></button>
          </div>
        )}
        <div style={{ fontSize: 11.5, color: error ? "var(--rust)" : "var(--ink-soft)", marginTop: 4 }}>
          {error || `Updated ${updatedLabel} · used to convert USD product costs to GBP`}
        </div>
      </div>
      {!editing && (
        <div style={{ display: "flex", gap: 6 }}>
          <button className="nmh-btn" style={styles.secondaryBtnSm} onClick={refresh} disabled={refreshing}>
            {refreshing ? "Refreshing…" : "Refresh rate"}
          </button>
          <button className="nmh-btn" style={styles.secondaryBtnSm} onClick={() => { setVal(data.fxRate || ""); setEditing(true); }}>
            Set manually
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Products / Inventory                                                     */
/* ---------------------------------------------------------------------- */

function Products({ data, setData, userId }) {
  const [form, setForm] = useState(null);
  const [saleFor, setSaleFor] = useState(null);
  const [stockFor, setStockFor] = useState(null);
  const [guideFor, setGuideFor] = useState(null);
  const [sampleFor, setSampleFor] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState("all");

  const addOrUpdate = (product) => {
    setData((d) => {
      const exists = d.products.some((p) => p.id === product.id);
      return { ...d, products: exists ? d.products.map((p) => (p.id === product.id ? product : p)) : [...d.products, product] };
    });
    setForm(null);
  };

  const remove = (id) => {
    if (!window.confirm("Delete this product? Its logged sales will also be removed from Income so revenue doesn't linger for a product that no longer exists.")) return;
    const product = data.products.find((p) => p.id === id);
    if (product?.imagePath) deleteProductImage(product.imagePath);
    setData((d) => ({
      ...d,
      products: d.products.filter((p) => p.id !== id),
      income: d.income.filter((i) => !(i.source === "sale" && i.productId === id)),
    }));
  };

  const logSample = (product, qty, unitCost) => {
    const q = Number(qty);
    const cost = Number(unitCost);
    if (!q || q <= 0 || !cost || cost <= 0) return;
    setData((d) => ({
      ...d,
      expenses: [
        ...d.expenses,
        {
          id: uid(),
          description: `${product.name} — sample order × ${q}`,
          amount: q * cost,
          type: "standalone",
          frequency: null,
          dueDate: todayISO(),
          status: "paid",
          category: "Sampling",
          source: "sample",
          productId: product.id,
        },
      ],
    }));
    setSampleFor(null);
  };

  const logSale = (product, size, qty) => {
    const q = Number(qty);
    if (!q || q <= 0) return;
    setData((d) => ({
      ...d,
      products: d.products.map((p) => {
        if (p.id !== product.id) return p;
        if (size && p.stockBySize) {
          const stockBySize = { ...p.stockBySize, [size]: Math.max((Number(p.stockBySize[size]) || 0) - q, 0) };
          const soldBySize = { ...(p.soldBySize || {}), [size]: (Number(p.soldBySize?.[size]) || 0) + q };
          return { ...p, stockBySize, soldBySize, stock: sumSizes(stockBySize), sold: (Number(p.sold) || 0) + q };
        }
        return { ...p, stock: Math.max((Number(p.stock) || 0) - q, 0), sold: (Number(p.sold) || 0) + q };
      }),
      income: [
        ...d.income,
        {
          id: uid(),
          description: `${product.name}${size ? ` (${size})` : ""} × ${q}`,
          amount: q * (Number(product.salePrice) || 0),
          type: "standalone",
          frequency: null,
          dueDate: todayISO(),
          status: "paid",
          source: "sale",
          productId: product.id,
        },
      ],
    }));
    setSaleFor(null);
  };

  const saveStock = (product, stockBySize) => {
    setData((d) => ({
      ...d,
      products: d.products.map((p) => (p.id === product.id ? { ...p, stockBySize, stock: sumSizes(stockBySize) } : p)),
    }));
    setStockFor(null);
  };

  const restock = (product, qty) => {
    const q = Number(qty);
    if (!q || q <= 0) return;
    setData((d) => ({
      ...d,
      products: d.products.map((p) => (p.id === product.id ? { ...p, stock: (Number(p.stock) || 0) + q } : p)),
    }));
    setStockFor(null);
  };

  const visibleProducts = data.products.filter((p) => categoryFilter === "all" || p.categoryId === categoryFilter);

  return (
    <div>
      <SectionHeader
        title="Products"
        sub="Cost tiers, sale price, stock and units sold"
        action={<button className="nmh-btn" style={styles.primaryBtn} onClick={() => setForm({})}><Plus size={14} /> Add product</button>}
      />

      <FxRateCard data={data} setData={setData} />

      {data.categories.length > 0 && (
        <div style={{ display: "flex", gap: 6, marginBottom: 14, flexWrap: "wrap" }}>
          <FilterPill label={`All (${data.products.length})`} active={categoryFilter === "all"} onClick={() => setCategoryFilter("all")} />
          {data.categories.map((c) => (
            <FilterPill
              key={c.id}
              label={`${c.name} (${data.products.filter((p) => p.categoryId === c.id).length})`}
              active={categoryFilter === c.id}
              onClick={() => setCategoryFilter(c.id)}
            />
          ))}
        </div>
      )}

      {form && <ProductForm initial={form} userId={userId} fxRate={data.fxRate} categories={data.categories} onSave={addOrUpdate} onCancel={() => setForm(null)} />}

      {visibleProducts.length === 0 && !form && <div style={styles.card}><EmptyRow text="No products here yet." /></div>}

      <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 14 }}>
        {visibleProducts.map((p) => {
          const margin50 = (Number(p.salePrice) || 0) - bestCost(p);
          const marginSample = (Number(p.salePrice) || 0) - worstCost(p);
          const marginPct = p.salePrice ? Math.round((margin50 / p.salePrice) * 100) : 0;
          const lowStock = Number(p.stock) <= 3;
          const category = data.categories.find((c) => c.id === p.categoryId);
          const hasSizes = !!(category?.sizes?.length);
          const hasGuide = !!(category?.measurementFields?.length);
          return (
            <div key={p.id} style={styles.card}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 10 }}>
                <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                  {p.imageUrl ? (
                    <img src={p.imageUrl} alt={p.name} style={styles.productThumb} />
                  ) : (
                    <div style={{ ...styles.productThumb, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-soft)" }}>
                      <Package size={20} />
                    </div>
                  )}
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <div style={{ fontFamily: "var(--font-display)", fontSize: 19, fontWeight: 600 }}>{p.name}</div>
                      {category && <span style={styles.pill}>{category.name}</span>}
                    </div>
                    <div style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, color: "var(--ink-soft)", marginTop: 2 }}>
                      Sale price {fmtGBP2(p.salePrice)} · margin ~{fmtGBP2(margin50)} ({marginPct}%) at best batch
                    </div>
                    {p.description && <div style={{ fontSize: 12.5, color: "var(--ink-soft)", marginTop: 4, maxWidth: 420 }}>{p.description}</div>}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {hasGuide && (
                    <button className="nmh-btn" style={styles.secondaryBtnSm} onClick={() => setGuideFor(guideFor === p.id ? null : p.id)}>
                      <Ruler size={13} /> Size guide
                    </button>
                  )}
                  <button className="nmh-btn" style={styles.secondaryBtnSm} onClick={() => setStockFor(p)}>
                    <PackagePlus size={13} /> {hasSizes ? "Manage stock" : "Restock"}
                  </button>
                  <button className="nmh-btn" style={{ ...styles.secondaryBtnSm, background: "var(--charcoal)", color: "#fff", border: "none" }} onClick={() => setSaleFor(p)}><ShoppingBag size={13} /> Log sale</button>
                  <button className="nmh-btn" style={styles.secondaryBtnSm} onClick={() => setSampleFor(p)}><FlaskConical size={13} /> Log sample</button>
                  <button className="nmh-btn" style={styles.iconGhost} onClick={() => setForm(p)}><Pencil size={14} /></button>
                  <button className="nmh-btn" style={styles.iconGhost} onClick={() => remove(p.id)}><Trash2 size={14} /></button>
                </div>
              </div>

              {guideFor === p.id && (
                <div style={{ marginTop: 12, padding: 12, background: "var(--paper)", borderRadius: 8 }}>
                  <SizeGuideTable category={category} />
                </div>
              )}

              {saleFor?.id === p.id && (
                hasSizes ? (
                  <SaleForm sizes={category.sizes} stockBySize={p.stockBySize} onSubmit={(size, q) => logSale(p, size, q)} onCancel={() => setSaleFor(null)} />
                ) : (
                  <InlineQtyForm label="Units sold" cta="Log sale" onSubmit={(q) => logSale(p, null, q)} onCancel={() => setSaleFor(null)} />
                )
              )}

              {stockFor?.id === p.id && (
                hasSizes ? (
                  <StockManager sizes={category.sizes} stockBySize={p.stockBySize} onSave={(sbs) => saveStock(p, sbs)} onCancel={() => setStockFor(null)} />
                ) : (
                  <InlineQtyForm label="Units received" cta="Add to stock" onSubmit={(q) => restock(p, q)} onCancel={() => setStockFor(null)} />
                )
              )}

              {sampleFor?.id === p.id && (
                <SampleOrderForm defaultCost={p.sampleCost} onSubmit={(q, cost) => logSample(p, q, cost)} onCancel={() => setSampleFor(null)} />
              )}


              <div style={styles.priceGrid}>
                <PriceCell label="Sample / single unit" value={p.sampleCost} />
                <PriceCell label="Cost @ 10" value={p.cost10} />
                <PriceCell label="Cost @ 20" value={p.cost20} />
                <PriceCell label="Cost @ 50" value={p.cost50} />
              </div>

              {hasSizes && p.stockBySize && (
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12 }}>
                  {category.sizes.map((s) => (
                    <span key={s} style={{ ...styles.pill, fontSize: 11.5 }}>
                      {s}: {p.stockBySize?.[s] ?? 0}
                    </span>
                  ))}
                </div>
              )}

              <div style={{ display: "flex", gap: 18, marginTop: 12, flexWrap: "wrap" }}>
                <MiniStat label="Stock on hand" value={p.stock ?? 0} warn={lowStock} />
                <MiniStat label="Units sold" value={p.sold ?? 0} />
                <MiniStat label="Worst-case margin" value={fmtGBP2(marginSample)} />
                <MiniStat label="Revenue to date" value={fmtGBP((Number(p.sold) || 0) * (Number(p.salePrice) || 0))} />
              </div>

              {p.notes && <div style={{ fontSize: 12.5, color: "var(--ink-soft)", marginTop: 10 }}>{p.notes}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StockManager({ sizes, stockBySize, onSave, onCancel }) {
  const [values, setValues] = useState(() => {
    const init = {};
    sizes.forEach((s) => { init[s] = stockBySize?.[s] ?? 0; });
    return init;
  });

  const setVal = (size, v) => setValues((old) => ({ ...old, [size]: v }));

  return (
    <div style={{ marginTop: 10, padding: 12, background: "var(--paper)", borderRadius: 8 }}>
      <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 8 }}>Set current stock for each size:</div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
        {sizes.map((s) => (
          <div key={s}>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--ink-soft)", marginBottom: 3 }}>{s}</div>
            <input type="number" style={{ ...styles.input, width: 64 }} value={values[s]} onChange={(e) => setVal(s, e.target.value)} />
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="nmh-btn" style={styles.primaryBtn} onClick={() => onSave(values)}>Save stock</button>
        <button className="nmh-btn" style={styles.iconGhost} onClick={onCancel}><X size={16} /></button>
      </div>
    </div>
  );
}

function SaleForm({ sizes, stockBySize, onSubmit, onCancel }) {
  const [size, setSize] = useState(sizes[0] || "");
  const [qty, setQty] = useState("");
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, padding: 10, background: "var(--paper)", borderRadius: 8, flexWrap: "wrap" }}>
      <span style={{ fontSize: 12.5, color: "var(--ink-soft)" }}>Size</span>
      <select style={{ ...styles.input, width: 90 }} value={size} onChange={(e) => setSize(e.target.value)}>
        {sizes.map((s) => <option key={s} value={s}>{s} ({stockBySize?.[s] ?? 0} in stock)</option>)}
      </select>
      <span style={{ fontSize: 12.5, color: "var(--ink-soft)" }}>Units sold</span>
      <input autoFocus type="number" value={qty} onChange={(e) => setQty(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onSubmit(size, qty)} style={{ ...styles.input, width: 80 }} />
      <button className="nmh-btn" style={{ ...styles.primaryBtn, background: "var(--charcoal)" }} onClick={() => onSubmit(size, qty)}>Log sale</button>
      <button className="nmh-btn" style={styles.iconGhost} onClick={onCancel}><X size={16} /></button>
    </div>
  );
}

function SampleOrderForm({ defaultCost, onSubmit, onCancel }) {
  const [qty, setQty] = useState(1);
  const [cost, setCost] = useState(defaultCost || "");

  return (
    <div style={{ marginTop: 10, padding: 10, background: "var(--paper)", borderRadius: 8 }}>
      <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 8 }}>
        Logs an expense for ordering a sample — subtracted from your finances just like any other expense.
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, color: "var(--ink-soft)" }}>Units</span>
        <input autoFocus type="number" value={qty} onChange={(e) => setQty(e.target.value)} style={{ ...styles.input, width: 70 }} />
        <span style={{ fontSize: 12.5, color: "var(--ink-soft)" }}>Cost per unit (£)</span>
        <input type="number" value={cost} onChange={(e) => setCost(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onSubmit(qty, cost)} style={{ ...styles.input, width: 90 }} />
        <button className="nmh-btn" style={styles.primaryBtn} onClick={() => onSubmit(qty, cost)}>Log sample order</button>
        <button className="nmh-btn" style={styles.iconGhost} onClick={onCancel}><X size={16} /></button>
      </div>
    </div>
  );
}

function PriceCell({ label, value }) {
  return (
    <div style={styles.priceCell}>
      <div style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: 0.5, textTransform: "uppercase", color: "var(--ink-soft)" }}>{label}</div>
      <div style={{ fontFamily: "var(--font-mono)", fontSize: 15, marginTop: 2 }}>{value ? fmtGBP2(value) : "—"}</div>
    </div>
  );
}

function MiniStat({ label, value, warn }) {
  return (
    <div>
      <div style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: 0.5, textTransform: "uppercase", color: "var(--ink-soft)" }}>{label}</div>
      <div style={{ fontFamily: "var(--font-mono)", fontSize: 15, color: warn ? "var(--rust)" : "var(--ink)", marginTop: 1 }}>{value}</div>
    </div>
  );
}

function InlineQtyForm({ label, cta, onSubmit, onCancel }) {
  const [qty, setQty] = useState("");
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, padding: 10, background: "var(--paper)", borderRadius: 8 }}>
      <span style={{ fontSize: 12.5, color: "var(--ink-soft)" }}>{label}</span>
      <input autoFocus type="number" value={qty} onChange={(e) => setQty(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onSubmit(qty)} style={{ ...styles.input, width: 90 }} />
      <button className="nmh-btn" style={styles.primaryBtn} onClick={() => onSubmit(qty)}>{cta}</button>
      <button className="nmh-btn" style={styles.iconGhost} onClick={onCancel}><X size={16} /></button>
    </div>
  );
}

function ProductForm({ initial, userId, fxRate, categories, onSave, onCancel }) {
  const [name, setName] = useState(initial.name || "");
  const [description, setDescription] = useState(initial.description || "");
  const [categoryId, setCategoryId] = useState(initial.categoryId || "");
  const [sampleCost, setSampleCost] = useState(initial.sampleCost ?? "");
  const [cost10, setCost10] = useState(initial.cost10 ?? "");
  const [cost20, setCost20] = useState(initial.cost20 ?? "");
  const [cost50, setCost50] = useState(initial.cost50 ?? "");
  const [salePrice, setSalePrice] = useState(initial.salePrice ?? "");
  const [stock, setStock] = useState(initial.stock ?? 0);
  const [notes, setNotes] = useState(initial.notes || "");
  const [imageUrl, setImageUrl] = useState(initial.imageUrl || "");
  const [imagePath, setImagePath] = useState(initial.imagePath || "");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [costCurrency, setCostCurrency] = useState("GBP"); // costs are always stored in GBP; this just controls entry mode

  const selectedCategory = categories.find((c) => c.id === categoryId);
  const hasSizes = !!(selectedCategory?.sizes?.length);

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadError("");
    try {
      const oldPath = imagePath;
      const { path, url } = await uploadProductImage(userId, file);
      setImageUrl(url);
      setImagePath(path);
      if (oldPath) deleteProductImage(oldPath);
    } catch (err) {
      console.error(err);
      setUploadError("Upload failed — try a smaller image or check your connection.");
    } finally {
      setUploading(false);
    }
  };

  const toGBP = (n) => (costCurrency === "USD" ? Number(n || 0) * (Number(fxRate) || 0) : Number(n || 0));
  const preview = (n) => (costCurrency === "USD" && fxRate && n ? `≈ ${fmtGBP2(toGBP(n))}` : null);

  const save = () => {
    if (!name.trim()) return;
    onSave({
      id: initial.id || uid(),
      name: name.trim(),
      description: description.trim(),
      categoryId: categoryId || null,
      imageUrl,
      imagePath,
      sampleCost: toGBP(sampleCost),
      cost10: toGBP(cost10),
      cost20: toGBP(cost20),
      cost50: toGBP(cost50),
      salePrice: Number(salePrice) || 0,
      stock: hasSizes ? sumSizes(initial.stockBySize) : Number(stock) || 0,
      stockBySize: hasSizes ? (initial.stockBySize || null) : null,
      soldBySize: hasSizes ? (initial.soldBySize || null) : null,
      sold: initial.sold || 0,
      notes: notes.trim(),
    });
  };

  return (
    <div style={{ ...styles.card, marginBottom: 14, background: "var(--paper-raised)" }}>
      <div style={styles.formGrid}>
        <Field label="Product photo" span={2}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {imageUrl ? (
              <img src={imageUrl} alt="" style={styles.productThumb} />
            ) : (
              <div style={{ ...styles.productThumb, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-soft)" }}>
                <Package size={20} />
              </div>
            )}
            <div>
              <input type="file" accept="image/*" onChange={handleFile} disabled={uploading} style={{ fontSize: 12.5 }} />
              {uploading && <div style={{ fontSize: 11.5, color: "var(--ink-soft)", marginTop: 4 }}>Uploading…</div>}
              {uploadError && <div style={{ fontSize: 11.5, color: "var(--rust)", marginTop: 4 }}>{uploadError}</div>}
            </div>
          </div>
        </Field>

        <Field label="Product name" span={2}><input style={styles.input} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Forest Green Rugby Polo" /></Field>
        <Field label="Description" span={2}><textarea style={{ ...styles.input, minHeight: 50 }} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Short description — fabric, fit, colourway" /></Field>

        <Field label="Category">
          <select style={styles.input} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">No category</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>

        <Field label="Sale price (£)"><input type="number" style={styles.input} value={salePrice} onChange={(e) => setSalePrice(e.target.value)} placeholder="0" /></Field>

        {!hasSizes && (
          <Field label="Starting stock"><input type="number" style={styles.input} value={stock} onChange={(e) => setStock(e.target.value)} placeholder="0" /></Field>
        )}
        {hasSizes && (
          <Field label="Stock">
            <div style={{ fontSize: 12.5, color: "var(--ink-soft)", paddingTop: 8 }}>
              Tracked per size ({selectedCategory.sizes.join(", ")}) — set quantities from "Manage stock" after saving.
            </div>
          </Field>
        )}

        <Field label="Supplier cost currency" span={2}>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="nmh-btn" onClick={() => setCostCurrency("GBP")} style={{ ...styles.secondaryBtnSm, background: costCurrency === "GBP" ? "var(--charcoal)" : "transparent", color: costCurrency === "GBP" ? "#fff" : "var(--ink)" }}>£ GBP</button>
            <button type="button" className="nmh-btn" onClick={() => setCostCurrency("USD")} style={{ ...styles.secondaryBtnSm, background: costCurrency === "USD" ? "var(--charcoal)" : "transparent", color: costCurrency === "USD" ? "#fff" : "var(--ink)" }}>$ USD</button>
            {costCurrency === "USD" && !fxRate && <span style={{ fontSize: 11.5, color: "var(--rust)", alignSelf: "center" }}>No rate set yet — check the card above.</span>}
          </div>
        </Field>

        <Field label={`Sample / single unit cost (${costCurrency === "USD" ? "$" : "£"})`}>
          <input type="number" style={styles.input} value={sampleCost} onChange={(e) => setSampleCost(e.target.value)} placeholder="0" />
          {preview(sampleCost) && <div style={styles.fxPreview}>{preview(sampleCost)}</div>}
        </Field>
        <Field label={`Cost @ qty 10 (${costCurrency === "USD" ? "$" : "£"}/unit)`}>
          <input type="number" style={styles.input} value={cost10} onChange={(e) => setCost10(e.target.value)} placeholder="0" />
          {preview(cost10) && <div style={styles.fxPreview}>{preview(cost10)}</div>}
        </Field>
        <Field label={`Cost @ qty 20 (${costCurrency === "USD" ? "$" : "£"}/unit)`}>
          <input type="number" style={styles.input} value={cost20} onChange={(e) => setCost20(e.target.value)} placeholder="0" />
          {preview(cost20) && <div style={styles.fxPreview}>{preview(cost20)}</div>}
        </Field>
        <Field label={`Cost @ qty 50 (${costCurrency === "USD" ? "$" : "£"}/unit)`}>
          <input type="number" style={styles.input} value={cost50} onChange={(e) => setCost50(e.target.value)} placeholder="0" />
          {preview(cost50) && <div style={styles.fxPreview}>{preview(cost50)}</div>}
        </Field>

        <Field label="Notes" span={2}><textarea style={{ ...styles.input, minHeight: 50 }} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Supplier, sizing, fabric, anything worth remembering" /></Field>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
        <button className="nmh-btn" style={styles.primaryBtn} onClick={save} disabled={uploading}>Save product</button>
        <button className="nmh-btn" style={styles.secondaryBtn} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Income / Expenses shared ledger                                         */
/* ---------------------------------------------------------------------- */

function Ledger({ kind, data, setData }) {
  const [form, setForm] = useState(null);
  const isIncome = kind === "income";
  const items = data[kind].slice().sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || ""));

  const addOrUpdate = (item) => {
    setData((d) => {
      const exists = d[kind].some((i) => i.id === item.id);
      return { ...d, [kind]: exists ? d[kind].map((i) => (i.id === item.id ? item : i)) : [...d[kind], item] };
    });
    setForm(null);
  };

  const remove = (id) => setData((d) => ({ ...d, [kind]: d[kind].filter((i) => i.id !== id) }));

  const setStatus = (item, status) => {
    setData((d) => {
      let next = { ...item, status };
      if (item.type === "recurring" && status === "paid") {
        next = { ...next, status: "pending", dueDate: addInterval(item.dueDate, item.frequency) };
      }
      return { ...d, [kind]: d[kind].map((i) => (i.id === item.id ? next : i)) };
    });
  };

  return (
    <div>
      <SectionHeader
        title={isIncome ? "Income" : "Expenses"}
        sub={isIncome ? "Product sales plus any other income, recurring or standalone" : "Recurring or standalone — categorise for the cost breakdown"}
        action={<button className="nmh-btn" style={styles.primaryBtn} onClick={() => setForm({})}><Plus size={14} /> Add {isIncome ? "income" : "expense"}</button>}
      />

      {form && <ItemForm kind={kind} initial={form} onSave={addOrUpdate} onCancel={() => setForm(null)} />}

      <div style={{ ...styles.card, padding: 0, overflow: "hidden", marginTop: 14 }}>
        {items.length === 0 && <div style={{ padding: 18 }}><EmptyRow text={`No ${isIncome ? "income" : "expenses"} yet.`} /></div>}
        {items.map((item) => {
          const overdue = isOverdue(item);
          return (
            <div key={item.id} className="nmh-row" style={styles.ledgerRow}>
              <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 14, fontWeight: 500 }}>{item.description || "Untitled"}</span>
                  {item.type === "recurring" && <span style={styles.pill}><Repeat size={10} /> {FREQ_LABEL[item.frequency]}</span>}
                  {item.source === "sale" && <span style={{ ...styles.pill, color: "var(--olive)" }}>Product sale</span>}
                  {!isIncome && item.category && <span style={{ ...styles.pill, color: CATEGORY_COLORS[item.category] || "var(--ink-soft)" }}>{item.category}</span>}
                </div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: overdue ? "var(--rust)" : "var(--ink-soft)" }}>
                  {overdue ? "Overdue · " : ""}Due {fmtDate(item.dueDate)}
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 15 }}>{fmtGBP(item.amount)}</span>
                <StatusBadge status={overdue ? "overdue" : item.status} />
                <div style={{ display: "flex", gap: 4 }}>
                  {isIncome && item.status === "pending" && (
                    <button className="nmh-btn" style={styles.iconGhost} title="Mark sent" onClick={() => setStatus(item, "sent")}><Send size={13} /></button>
                  )}
                  {item.status !== "paid" && (
                    <button className="nmh-btn" style={styles.iconGhost} title="Mark paid" onClick={() => setStatus(item, "paid")}><Check size={14} /></button>
                  )}
                  <button className="nmh-btn" style={styles.iconGhost} title="Edit" onClick={() => setForm(item)}><Pencil size={13} /></button>
                  <button className="nmh-btn" style={styles.iconGhost} title="Delete" onClick={() => remove(item.id)}><Trash2 size={13} /></button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StatusBadge({ status }) {
  const map = {
    pending: { label: "Pending", bg: "#EDE7DA", fg: "var(--ink-soft)" },
    sent: { label: "Sent", bg: "var(--amber-soft)", fg: "#7A5A28" },
    paid: { label: "Paid", bg: "var(--olive-soft)", fg: "#4A5537" },
    overdue: { label: "Overdue", bg: "var(--rust-soft)", fg: "var(--rust)" },
  };
  const s = map[status] || map.pending;
  return <span style={{ fontSize: 11, fontFamily: "var(--font-mono)", padding: "3px 8px", borderRadius: 20, background: s.bg, color: s.fg, whiteSpace: "nowrap" }}>{s.label}</span>;
}

function ItemForm({ kind, initial, onSave, onCancel }) {
  const isIncome = kind === "income";
  const [description, setDescription] = useState(initial.description || "");
  const [amount, setAmount] = useState(initial.amount ?? "");
  const [type, setType] = useState(initial.type || "standalone");
  const [frequency, setFrequency] = useState(initial.frequency || "monthly");
  const [dueDate, setDueDate] = useState(initial.dueDate || todayISO());
  const [category, setCategory] = useState(initial.category || EXPENSE_CATEGORIES[0]);

  const save = () => {
    if (!description.trim() || !amount) return;
    onSave({
      id: initial.id || uid(),
      description: description.trim(),
      amount: Number(amount),
      type,
      frequency: type === "recurring" ? frequency : null,
      dueDate,
      status: initial.status || "pending",
      category: !isIncome ? category : undefined,
      source: initial.source,
      productId: initial.productId,
    });
  };

  return (
    <div style={{ ...styles.card, marginBottom: 14, background: "var(--paper-raised)" }}>
      <div style={styles.formGrid}>
        <Field label="Description" span={2}>
          <input style={styles.input} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={isIncome ? "e.g. Wholesale order — Tan'Gun" : "e.g. Instagram ads, photoshoot model fee"} />
        </Field>
        <Field label="Amount (£)"><input type="number" style={styles.input} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></Field>

        <Field label="Type">
          <select style={styles.input} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="standalone">Standalone</option>
            <option value="recurring">Recurring</option>
          </select>
        </Field>
        {type === "recurring" && (
          <Field label="Frequency">
            <select style={styles.input} value={frequency} onChange={(e) => setFrequency(e.target.value)}>
              <option value="weekly">Weekly</option>
              <option value="fortnightly">Fortnightly</option>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="yearly">Yearly</option>
            </select>
          </Field>
        )}
        <Field label={type === "recurring" ? "Next due date" : "Due date"}>
          <input type="date" style={styles.input} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Field>

        {!isIncome && (
          <Field label="Category">
            <select style={styles.input} value={category} onChange={(e) => setCategory(e.target.value)}>
              {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
        )}
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
        <button className="nmh-btn" style={styles.primaryBtn} onClick={save}>Save</button>
        <button className="nmh-btn" style={styles.secondaryBtn} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Small shared bits                                                        */
/* ---------------------------------------------------------------------- */

function SectionHeader({ title, sub, action }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginBottom: 16, flexWrap: "wrap", gap: 10 }}>
      <div>
        <div style={{ fontFamily: "var(--font-display)", fontSize: 26, fontWeight: 600 }}>{title}</div>
        <div style={{ fontSize: 13, color: "var(--ink-soft)", marginTop: 2 }}>{sub}</div>
      </div>
      {action}
    </div>
  );
}

function Field({ label, children, span }) {
  return (
    <div style={{ gridColumn: span ? `span ${span}` : "span 1" }}>
      <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, letterSpacing: 0.6, textTransform: "uppercase", color: "var(--ink-soft)", marginBottom: 5 }}>{label}</div>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Styles                                                                    */
/* ---------------------------------------------------------------------- */

const styles = {
  app: { display: "flex", minHeight: "100vh", background: "var(--paper)", color: "var(--ink)", fontFamily: "var(--font-body)" },
  loadingWrap: { display: "flex", alignItems: "center", justifyContent: "center", minHeight: "100vh", background: "#F4F0E9" },
  loadingCard: { display: "flex", alignItems: "center", gap: 10, color: "#6B6053" },
  sidebar: { width: 210, background: "var(--charcoal)", padding: "22px 16px", display: "flex", flexDirection: "column", flexShrink: 0 },
  brandMark: { display: "flex", alignItems: "center", gap: 10 },
  brandGlyph: { width: 34, height: 34, borderRadius: 8, background: "rgba(255,255,255,0.1)", color: "#D8A14C", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "var(--font-display)", fontSize: 18, fontWeight: 700 },
  navItem: { display: "flex", alignItems: "center", gap: 10, padding: "9px 12px", borderRadius: 6, border: "none", fontFamily: "var(--font-body)", fontSize: 13.5, textAlign: "left" },
  resetBtn: { background: "transparent", border: "1px solid rgba(255,255,255,0.15)", color: "#A79B85", fontSize: 11.5, padding: "7px 10px", borderRadius: 6, width: "100%" },
  main: { flex: 1, display: "flex", flexDirection: "column", minWidth: 0 },
  topbar: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 24px", borderBottom: "1px solid var(--line)", background: "var(--paper-raised)" },
  content: { padding: 24, overflowY: "auto" },
  card: { background: "var(--paper-raised)", border: "1px solid var(--line)", borderRadius: 10, padding: "16px 18px" },
  cardHeader: { fontFamily: "var(--font-mono)", fontSize: 11.5, letterSpacing: 0.8, textTransform: "uppercase", color: "var(--ink-soft)", marginBottom: 6 },
  tape: { background: "var(--paper-raised)", border: "1px solid", borderRadius: 10, padding: "22px 26px", position: "relative" },
  tapePerforation: { position: "absolute", top: 0, left: 0, right: 0, height: 3, backgroundImage: "radial-gradient(circle, var(--paper) 1.5px, transparent 1.6px)", backgroundSize: "10px 3px", backgroundRepeat: "repeat-x" },
  miniRow: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 0", borderBottom: "1px solid var(--line)" },
  ledgerRow: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 18px", borderBottom: "1px solid var(--line)", gap: 12 },
  pill: { fontSize: 10.5, fontFamily: "var(--font-mono)", background: "var(--paper)", color: "var(--ink-soft)", padding: "2px 7px", borderRadius: 20, display: "inline-flex", alignItems: "center", gap: 3 },
  input: { width: "100%", padding: "8px 10px", borderRadius: 6, border: "1px solid var(--line)", fontFamily: "var(--font-body)", fontSize: 13.5, background: "#fff", color: "var(--ink)" },
  formGrid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 },
  primaryBtn: { display: "flex", alignItems: "center", gap: 6, background: "var(--charcoal)", color: "#fff", border: "none", padding: "8px 14px", borderRadius: 7, fontSize: 13, fontFamily: "var(--font-body)", fontWeight: 500 },
  secondaryBtn: { background: "transparent", border: "1px solid var(--line)", color: "var(--ink)", padding: "8px 14px", borderRadius: 7, fontSize: 13, fontFamily: "var(--font-body)" },
  secondaryBtnSm: { display: "flex", alignItems: "center", gap: 5, background: "transparent", border: "1px solid var(--line)", color: "var(--ink)", padding: "6px 10px", borderRadius: 7, fontSize: 12, fontFamily: "var(--font-body)" },
  iconGhost: { background: "transparent", border: "1px solid var(--line)", borderRadius: 6, padding: 6, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-soft)" },
  priceGrid: { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--line)" },
  priceCell: { background: "var(--paper)", borderRadius: 8, padding: "8px 10px" },
  productThumb: { width: 64, height: 64, borderRadius: 8, objectFit: "cover", background: "var(--paper)", border: "1px solid var(--line)", flexShrink: 0 },
  fxPreview: { fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--olive)", marginTop: 4 },
  sizeTable: { width: "100%", borderCollapse: "collapse", fontSize: 12.5 },
  sizeTh: { textAlign: "left", padding: "6px 10px", borderBottom: "1px solid var(--line)", fontFamily: "var(--font-mono)", fontSize: 10.5, letterSpacing: 0.5, textTransform: "uppercase", color: "var(--ink-soft)" },
  sizeTd: { padding: "6px 10px", borderBottom: "1px solid var(--line)" },
};
