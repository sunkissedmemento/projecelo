"use client";
import { useState, useCallback } from "react";

const CATEGORIES = ["needs", "wants", "savings"];
const CAT_COLOR = { needs: "#1D9E75", wants: "#378ADD", savings: "#7F77DD" };
const CAT_BG   = { needs: "#E1F5EE", wants: "#E6F1FB", savings: "#EEEDFE" };
const CAT_LABEL = { needs: "Needs", wants: "Wants", savings: "Savings" };
const MOCK_ADDRESS = "0x3a9f...c8E2";

const BUDGET_VAULT_ABI = [
  "function deposit(uint256 amount) external",
  "function withdraw(uint256 amount, string category) external",
  "function getBalance() view returns (uint256)",
  "function setDailyLimit(uint256 limit) external",
  "function lockSavings(uint256 amount, uint256 unlockTime) external",
  "function reserveForBill(uint256 amount, address recipient, uint256 executeTime) external",
];

// ─── Gemini AI Coaching ───────────────────────────────────────────────────────
async function getAIInsights(profile, transactions, moneyState, geminiKey) {
  if (!geminiKey) throw new Error("NO_KEY");
  const monthly = profile.frequency === "monthly" ? profile.income : profile.income * 4;
  const now = Date.now();
  const spend = { needs: 0, wants: 0, savings: 0 };
  transactions.forEach((t) => {
    if (now - t.timestamp <= 30 * 86400000) spend[t.category] = (spend[t.category] || 0) + t.amount;
  });
  const prompt = `You are a financial coach for a MiniPay (Celo blockchain) budget app user in the Philippines.

USER PROFILE:
- Monthly income: ₱${monthly.toLocaleString()}
- Budget split: ${profile.allocation.needs}% needs / ${profile.allocation.wants}% wants / ${profile.allocation.savings}% savings
- Daily limit: ₱${profile.dailyLimit} (${profile.mode} mode)

THIS MONTH'S SPENDING:
- Needs: ₱${spend.needs.toLocaleString()} / budget ₱${Math.round(monthly * profile.allocation.needs / 100).toLocaleString()}
- Wants: ₱${spend.wants.toLocaleString()} / budget ₱${Math.round(monthly * profile.allocation.wants / 100).toLocaleString()}

CURRENT BALANCES:
- Total: ₱${moneyState.totalBalance.toLocaleString()}
- Spendable today: ₱${moneyState.spendableToday.toLocaleString()}
- Locked savings: ₱${moneyState.lockedSavings.toLocaleString()}

SAVINGS GOALS:
${profile.savingsGoals.map((g) => {
  const daysLeft = Math.max(0, Math.round((new Date(g.deadline) - new Date()) / 86400000));
  return `- ${g.label}: ₱${g.saved.toLocaleString()} / ₱${g.target.toLocaleString()} (${((g.saved/g.target)*100).toFixed(0)}%), ${daysLeft} days left`;
}).join("\n")}

Respond ONLY in this format (under 160 words, use ₱):

STATUS: [one sentence on overall financial health]

WARNINGS:
• [specific warning with numbers, or "None"]

SUGGESTIONS:
• [actionable tip with ₱ amounts]
• [actionable tip]
• [optional third tip]`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${geminiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: 400, temperature: 0.7 },
      }),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Gemini error ${res.status}`);
  }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || "No insights returned.";
}

// ─── Auto-adjust allocation: keep sum = 100 ───────────────────────────────────
function autoAdjust(alloc, changed, newVal) {
  const v = Math.max(0, Math.min(100, parseInt(newVal) || 0));
  const others = CATEGORIES.filter((c) => c !== changed);
  const sumOthers = others.reduce((s, c) => s + alloc[c], 0);
  const remaining = 100 - v;
  const updated = { ...alloc, [changed]: v };
  if (sumOthers === 0) {
    updated[others[0]] = Math.floor(remaining / 2);
    updated[others[1]] = remaining - updated[others[0]];
  } else {
    let left = remaining;
    others.forEach((c, i) => {
      if (i === others.length - 1) { updated[c] = Math.max(0, left); }
      else { const share = Math.round((alloc[c] / sumOthers) * remaining); updated[c] = Math.max(0, share); left -= updated[c]; }
    });
  }
  const total = CATEGORIES.reduce((s, c) => s + updated[c], 0);
  if (total !== 100) updated[others[others.length - 1]] = Math.max(0, updated[others[others.length - 1]] + (100 - total));
  return updated;
}

// ─── Main App ─────────────────────────────────────────────────────────────────
export default function MiniPayBudget() {
  const [screen, setScreen] = useState("splash");
  const [onboardStep, setOnboardStep] = useState(0);
  const [aiInsight, setAiInsight] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState("");
  const [notification, setNotification] = useState(null);
  const [geminiKey, setGeminiKey] = useState("");
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [editingGoalId, setEditingGoalId] = useState<number | null>(null);
  const [newGoal, setNewGoal] = useState({ label: "", target: "", deadline: "", saved: "" });
  const [showNewGoalForm, setShowNewGoalForm] = useState(false);

  const [profile, setProfile] = useState({
    income: 25000,
    frequency: "monthly",
    allocation: { needs: 70, wants: 20, savings: 10 },
    dailyLimit: 500,
    mode: "flexible",
    bills: [
      { id: 1, name: "Rent", amount: 8000, dueDay: 1, freq: "monthly" },
      { id: 2, name: "Internet", amount: 1500, dueDay: 15, freq: "monthly" },
    ],
    savingsGoals: [
      { id: 1, label: "Emergency Fund", target: 50000, saved: 12000, deadline: "2025-12-31" },
      { id: 2, label: "New Phone",      target: 18000, saved: 4500,  deadline: "2025-09-30" },
    ],
    emergencyBuffer: 2000,
  });

  const [balances, setBalances] = useState({
    totalBalance: 18500,
    spendableToday: 320,
    lockedSavings: 5000,
    reservedForBills: 9500,
  });

  const [transactions, setTransactions] = useState([
    { id: "1", amount: 120, category: "needs", label: "Jeepney fare",  timestamp: Date.now() - 86400000 * 2, source: "manual" },
    { id: "2", amount: 350, category: "wants", label: "Jollibee lunch",timestamp: Date.now() - 86400000,     source: "manual" },
    { id: "3", amount: 80,  category: "needs", label: "Water refill",  timestamp: Date.now() - 3600000 * 5,  source: "manual" },
    { id: "4", amount: 200, category: "wants", label: "Coffee",        timestamp: Date.now() - 3600000 * 2,  source: "onchain" },
  ]);

  const [expenseForm, setExpenseForm]   = useState({ amount: "", category: "needs", label: "" });
  const [paymentForm, setPaymentForm]   = useState({ recipient: "", amount: "", date: "", label: "" });
  const [scheduledPayments, setScheduledPayments] = useState([
    { id: 1, recipient: "0xAb12...33Fd", amount: 1500, date: "2025-05-15", label: "Rent partial", status: "pending" },
  ]);

  // ── Helpers ──────────────────────────────────────────────────────────────────
  const showNotif = (msg, type = "info") => {
    setNotification({ msg, type });
    setTimeout(() => setNotification(null), 3000);
  };

  const spendByCategory = useCallback(() => {
    const now = Date.now(), month = 30 * 86400000;
    const r = { needs: 0, wants: 0, savings: 0 };
    transactions.forEach((t) => { if (now - t.timestamp <= month) r[t.category] += t.amount; });
    return r;
  }, [transactions]);

  const categoryBudgets = useCallback(() => {
    const m = profile.frequency === "monthly" ? profile.income : profile.income * 4;
    return { needs: m * profile.allocation.needs / 100, wants: m * profile.allocation.wants / 100, savings: m * profile.allocation.savings / 100 };
  }, [profile]);

  const handleAllocChange = (cat, val) => setProfile((p) => ({ ...p, allocation: autoAdjust(p.allocation, cat, val) }));

  // ── Actions ───────────────────────────────────────────────────────────────────
  const connectWallet = () => { showNotif("Wallet connected via MiniPay!", "success"); setTimeout(() => setScreen("onboarding"), 600); };

  const addExpense = () => {
    if (!expenseForm.amount || !expenseForm.label) return showNotif("Fill all fields", "error");
    const amt = parseFloat(expenseForm.amount);
    if (profile.mode === "strict" && amt > balances.spendableToday) return showNotif("Blocked! Exceeds daily limit", "error");
    if (profile.mode === "flexible" && amt > balances.spendableToday) showNotif("Warning: exceeds daily limit", "warning");
    setTransactions((p) => [{ id: Date.now().toString(), amount: amt, category: expenseForm.category, label: expenseForm.label, timestamp: Date.now(), source: "manual" }, ...p]);
    setBalances((p) => ({ ...p, totalBalance: p.totalBalance - amt, spendableToday: Math.max(0, p.spendableToday - amt) }));
    setExpenseForm({ amount: "", category: "needs", label: "" });
    showNotif("Expense logged!", "success");
    setScreen("dashboard");
  };

  const schedulePayment = () => {
    if (!paymentForm.recipient || !paymentForm.amount || !paymentForm.date) return showNotif("Fill all fields", "error");
    const amt = parseFloat(paymentForm.amount);
    setScheduledPayments((p) => [{ id: Date.now(), ...paymentForm, amount: amt, status: "pending" }, ...p]);
    setBalances((p) => ({ ...p, reservedForBills: p.reservedForBills + amt, spendableToday: Math.max(0, p.spendableToday - amt) }));
    setPaymentForm({ recipient: "", amount: "", date: "", label: "" });
    showNotif("Payment scheduled & funds reserved!", "success");
  };

  // ── Savings goal actions ───────────────────────────────────────────────────
  const updateGoalField = (id, field, val) => setProfile((p) => ({ ...p, savingsGoals: p.savingsGoals.map((g) => g.id === id ? { ...g, [field]: field === "label" ? val : parseFloat(val) || 0 } : g) }));
  const deleteGoal = (id) => { setProfile((p) => ({ ...p, savingsGoals: p.savingsGoals.filter((g) => g.id !== id) })); setEditingGoalId(null); showNotif("Goal removed", "info"); };
  const addGoal = () => {
    if (!newGoal.label || !newGoal.target || !newGoal.deadline) return showNotif("Fill label, target & deadline", "error");
    setProfile((p) => ({ ...p, savingsGoals: [...p.savingsGoals, { id: Date.now(), label: newGoal.label, target: parseFloat(newGoal.target), saved: parseFloat(newGoal.saved) || 0, deadline: newGoal.deadline }] }));
    setNewGoal({ label: "", target: "", deadline: "", saved: "" });
    setShowNewGoalForm(false);
    showNotif("Goal added!", "success");
  };
  const lockIntoGoal = (id, amt) => {
    if (balances.totalBalance < amt) return showNotif("Insufficient balance", "error");
    setProfile((p) => ({ ...p, savingsGoals: p.savingsGoals.map((g) => g.id === id ? { ...g, saved: g.saved + amt } : g) }));
    setBalances((p) => ({ ...p, lockedSavings: p.lockedSavings + amt, totalBalance: p.totalBalance - amt }));
    showNotif(`₱${amt.toLocaleString()} locked!`, "success");
  };

  // ── Gemini AI ──────────────────────────────────────────────────────────────
  const fetchInsights = async () => {
    setAiError(""); setAiInsight(""); setScreen("insights");
    if (!geminiKey) { setShowKeyInput(true); return; }
    setAiLoading(true);
    try { setAiInsight(await getAIInsights(profile, transactions, balances, geminiKey)); }
    catch (e) { if (e.message === "NO_KEY") setShowKeyInput(true); else setAiError(e.message || "Gemini error. Check your API key."); }
    setAiLoading(false);
  };

  const saveKeyAndFetch = async () => {
    if (!keyDraft.trim()) return showNotif("Enter a valid key", "error");
    const k = keyDraft.trim();
    setGeminiKey(k); setShowKeyInput(false); setAiLoading(true); setAiError("");
    try { setAiInsight(await getAIInsights(profile, transactions, balances, k)); }
    catch (e) { setAiError(e.message || "Invalid key or Gemini error."); }
    setAiLoading(false);
  };

  const deposit = (amount) => { setBalances((p) => ({ ...p, totalBalance: p.totalBalance + amount, spendableToday: p.spendableToday + Math.min(amount, profile.dailyLimit) })); showNotif(`Deposited ₱${amount.toLocaleString()} cUSD`, "success"); };

  const spend = spendByCategory();
  const budgets = categoryBudgets();
  const today = new Date().toLocaleDateString("en-PH", { month: "short", day: "numeric" });

  // ────────────────────────────── RENDER ──────────────────────────────────────
  return (
    <div style={{ fontFamily: "'DM Sans', system-ui, sans-serif", background: "var(--color-background-tertiary)", minHeight: "100vh", maxWidth: 420, margin: "0 auto" }}>

      {notification && (
        <div style={{ position: "fixed", top: 16, left: "50%", transform: "translateX(-50%)", background: notification.type === "success" ? "#1D9E75" : notification.type === "error" ? "#E24B4A" : notification.type === "warning" ? "#BA7517" : "#378ADD", color: "#fff", padding: "10px 20px", borderRadius: 24, fontSize: 13, fontWeight: 500, zIndex: 9999, whiteSpace: "nowrap", animation: "fadeIn 0.2s ease" }}>
          {notification.msg}
        </div>
      )}

      {/* ── SPLASH ── */}
      {screen === "splash" && (
        <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "2rem", background: "linear-gradient(160deg, #04342C 0%, #0F6E56 60%, #1D9E75 100%)" }}>
          <div style={{ width: 72, height: 72, borderRadius: 20, background: "rgba(255,255,255,0.15)", display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 24 }}>
            <svg width="40" height="40" viewBox="0 0 40 40" fill="none"><circle cx="20" cy="20" r="18" stroke="white" strokeWidth="2"/><path d="M12 24 L20 12 L28 24" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/><path d="M14 20 L26 20" stroke="white" strokeWidth="2.5" strokeLinecap="round"/></svg>
          </div>
          <h1 style={{ color: "white", fontSize: 28, fontWeight: 800, margin: "0 0 8px", letterSpacing: -0.5 }}>Minidget</h1>
          <p style={{ color: "rgba(255,255,255,0.7)", fontSize: 15, marginBottom: 48, textAlign: "center", lineHeight: 1.5 }}>Smart budgeting on Celo.<br/>AI-Fin coach.</p>
          <button onClick={connectWallet} style={{ width: "100%", maxWidth: 320, padding: 16, background: "white", color: "#0F6E56", border: "none", borderRadius: 16, fontSize: 16, fontWeight: 700, cursor: "pointer" }}>Connect MiniPay Wallet</button>
          <p style={{ color: "rgba(255,255,255,0.4)", fontSize: 11, marginTop: 16 }}>Non-custodial · Celo Network · cUSD</p>
        </div>
      )}

      {/* ── ONBOARDING ── */}
      {screen === "onboarding" && (
        <div style={{ padding: "24px 20px", minHeight: "100vh" }}>
          <div style={{ display: "flex", gap: 6, marginBottom: 32 }}>
            {[0,1,2,3].map((i) => <div key={i} style={{ flex: 1, height: 3, borderRadius: 2, background: i <= onboardStep ? "#1D9E75" : "var(--color-border-tertiary)", transition: "background 0.3s" }}/>)}
          </div>

          {/* Step 0 — Income */}
          {onboardStep === 0 && (
            <div>
              <h2 style={{ fontSize: 22, fontWeight: 700, marginBottom: 6, color: "var(--color-text-primary)" }}>Your Income</h2>
              <p style={{ color: "var(--color-text-secondary)", fontSize: 14, marginBottom: 28 }}>Set up your financial profile</p>
              <label style={{ fontSize: 13, color: "var(--color-text-secondary)", display: "block", marginBottom: 6 }}>Monthly income (₱)</label>
              <input type="number" value={profile.income} onChange={(e) => setProfile((p) => ({ ...p, income: +e.target.value }))}
                style={{ width: "100%", padding: "14px 16px", borderRadius: 12, border: "1.5px solid var(--color-border-secondary)", fontSize: 18, fontWeight: 600, color: "var(--color-text-primary)", background: "var(--color-background-primary)", boxSizing: "border-box", marginBottom: 16 }}/>
              <label style={{ fontSize: 13, color: "var(--color-text-secondary)", display: "block", marginBottom: 8 }}>Frequency</label>
              <div style={{ display: "flex", gap: 8, marginBottom: 20 }}>
                {["weekly","monthly"].map((f) => (
                  <button key={f} onClick={() => setProfile((p) => ({ ...p, frequency: f }))}
                    style={{ flex: 1, padding: 12, borderRadius: 10, border: `1.5px solid ${profile.frequency === f ? "#1D9E75" : "var(--color-border-tertiary)"}`, background: profile.frequency === f ? "#E1F5EE" : "var(--color-background-primary)", color: profile.frequency === f ? "#0F6E56" : "var(--color-text-secondary)", fontWeight: 600, cursor: "pointer", fontSize: 14 }}>
                    {f.charAt(0).toUpperCase()+f.slice(1)}
                  </button>
                ))}
              </div>
              <label style={{ fontSize: 13, color: "var(--color-text-secondary)", display: "block", marginBottom: 6 }}>Daily spending limit (₱)</label>
              <input type="number" value={profile.dailyLimit} onChange={(e) => setProfile((p) => ({ ...p, dailyLimit: +e.target.value }))}
                style={{ width: "100%", padding: "14px 16px", borderRadius: 12, border: "1.5px solid var(--color-border-secondary)", fontSize: 16, fontWeight: 600, color: "var(--color-text-primary)", background: "var(--color-background-primary)", boxSizing: "border-box" }}/>
            </div>
          )}

          {/* Step 1 — Budget allocation with auto-adjust */}
          {onboardStep === 1 && (
            <div>
              <h2 style={{ fontSize: 22, fontWeight: 700, marginBottom: 4, color: "var(--color-text-primary)" }}>Budget Allocation</h2>
              <p style={{ color: "var(--color-text-secondary)", fontSize: 14, marginBottom: 10 }}>Drag a slider — others auto-balance to 100%</p>
              <div style={{ background: "#E1F5EE", borderRadius: 10, padding: "8px 14px", marginBottom: 22, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "#085041" }}>Total: 100% ✓</span>
                <span style={{ fontSize: 11, color: "#0F6E56" }}>auto-adjusts others</span>
              </div>
              {CATEGORIES.map((cat) => (
                <div key={cat} style={{ marginBottom: 24 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <div style={{ width: 10, height: 10, borderRadius: "50%", background: CAT_COLOR[cat] }}/>
                      <span style={{ fontSize: 14, fontWeight: 600, color: "var(--color-text-primary)" }}>{CAT_LABEL[cat]}</span>
                    </div>
                    <span style={{ fontSize: 20, fontWeight: 800, color: CAT_COLOR[cat], minWidth: 46, textAlign: "right" }}>{profile.allocation[cat]}%</span>
                  </div>
                  <input type="range" min="0" max="100" step="1" value={profile.allocation[cat]}
                    onChange={(e) => handleAllocChange(cat, e.target.value)}
                    style={{ width: "100%", accentColor: CAT_COLOR[cat] }}/>
                  <div style={{ display: "flex", justifyContent: "space-between", marginTop: 5 }}>
                    <span style={{ fontSize: 12, color: "var(--color-text-tertiary)" }}>₱{Math.round(profile.income * profile.allocation[cat] / 100).toLocaleString()}/mo</span>
                    <span style={{ fontSize: 12, color: "var(--color-text-tertiary)" }}>≈ ₱{Math.round(profile.income * profile.allocation[cat] / 100 / 30).toLocaleString()}/day</span>
                  </div>
                  <div style={{ height: 5, background: "var(--color-background-secondary)", borderRadius: 3, marginTop: 6, overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${profile.allocation[cat]}%`, background: CAT_COLOR[cat], borderRadius: 3, transition: "width 0.15s" }}/>
                  </div>
                </div>
              ))}
              {/* stacked visual */}
              <div style={{ display: "flex", height: 12, borderRadius: 6, overflow: "hidden", gap: 2, marginTop: 4 }}>
                {CATEGORIES.map((cat) => (
                  <div key={cat} style={{ flex: profile.allocation[cat], background: CAT_COLOR[cat], transition: "flex 0.15s", minWidth: 2 }}/>
                ))}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6 }}>
                {CATEGORIES.map((cat) => <span key={cat} style={{ fontSize: 10, color: CAT_COLOR[cat], fontWeight: 700 }}>{CAT_LABEL[cat]} {profile.allocation[cat]}%</span>)}
              </div>
            </div>
          )}

          {/* Step 2 — Savings goals (editable) */}
          {onboardStep === 2 && (
            <div>
              <h2 style={{ fontSize: 22, fontWeight: 700, marginBottom: 6, color: "var(--color-text-primary)" }}>Savings Goals</h2>
              <p style={{ color: "var(--color-text-secondary)", fontSize: 14, marginBottom: 20 }}>What are you saving for? Edit names inline.</p>
              {profile.savingsGoals.map((g) => (
                <div key={g.id} style={{ background: "var(--color-background-primary)", borderRadius: 14, border: "0.5px solid var(--color-border-tertiary)", padding: "14px 16px", marginBottom: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                    <input value={g.label} onChange={(e) => updateGoalField(g.id, "label", e.target.value)}
                      style={{ flex: 1, fontSize: 14, fontWeight: 700, border: "none", borderBottom: "1.5px solid var(--color-border-secondary)", background: "transparent", color: "var(--color-text-primary)", outline: "none", padding: "2px 0" }}/>
                    <button onClick={() => deleteGoal(g.id)} style={{ background: "none", border: "none", color: "#E24B4A", fontSize: 18, cursor: "pointer", lineHeight: 1, padding: 0 }}>×</button>
                  </div>
                  <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                    <div style={{ flex: 1 }}>
                      <p style={{ fontSize: 10, color: "var(--color-text-tertiary)", margin: "0 0 3px" }}>Target ₱</p>
                      <input type="number" value={g.target} onChange={(e) => updateGoalField(g.id, "target", e.target.value)}
                        style={{ width: "100%", padding: "7px 9px", borderRadius: 8, border: "1px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-secondary)", color: "var(--color-text-primary)", boxSizing: "border-box" }}/>
                    </div>
                    <div style={{ flex: 1 }}>
                      <p style={{ fontSize: 10, color: "var(--color-text-tertiary)", margin: "0 0 3px" }}>Already saved ₱</p>
                      <input type="number" value={g.saved} onChange={(e) => updateGoalField(g.id, "saved", e.target.value)}
                        style={{ width: "100%", padding: "7px 9px", borderRadius: 8, border: "1px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-secondary)", color: "var(--color-text-primary)", boxSizing: "border-box" }}/>
                    </div>
                  </div>
                  <p style={{ fontSize: 10, color: "var(--color-text-tertiary)", margin: "0 0 3px" }}>Deadline</p>
                  <input type="date" value={g.deadline} onChange={(e) => updateGoalField(g.id, "deadline", e.target.value)}
                    style={{ width: "100%", padding: "7px 9px", borderRadius: 8, border: "1px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-secondary)", color: "var(--color-text-primary)", boxSizing: "border-box" }}/>
                </div>
              ))}
              {!showNewGoalForm ? (
                <button onClick={() => setShowNewGoalForm(true)}
                  style={{ width: "100%", padding: 13, borderRadius: 12, border: "1.5px dashed var(--color-border-secondary)", background: "transparent", color: "#7F77DD", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>
                  + Add Another Goal
                </button>
              ) : (
                <div style={{ background: "#EEEDFE", borderRadius: 14, padding: 16, border: "1.5px solid #AFA9EC" }}>
                  <p style={{ fontSize: 13, fontWeight: 700, color: "#3C3489", margin: "0 0 12px" }}>New Goal</p>
                  <input placeholder="Goal name" value={newGoal.label} onChange={(e) => setNewGoal((n) => ({ ...n, label: e.target.value }))}
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 9, border: "1.5px solid #AFA9EC", fontSize: 14, background: "white", color: "var(--color-text-primary)", boxSizing: "border-box", marginBottom: 8 }}/>
                  <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                    <input type="number" placeholder="Target ₱" value={newGoal.target} onChange={(e) => setNewGoal((n) => ({ ...n, target: e.target.value }))}
                      style={{ flex: 1, padding: "9px 10px", borderRadius: 9, border: "1.5px solid #AFA9EC", fontSize: 13, background: "white", color: "var(--color-text-primary)" }}/>
                    <input type="number" placeholder="Saved ₱" value={newGoal.saved} onChange={(e) => setNewGoal((n) => ({ ...n, saved: e.target.value }))}
                      style={{ flex: 1, padding: "9px 10px", borderRadius: 9, border: "1.5px solid #AFA9EC", fontSize: 13, background: "white", color: "var(--color-text-primary)" }}/>
                  </div>
                  <input type="date" value={newGoal.deadline} onChange={(e) => setNewGoal((n) => ({ ...n, deadline: e.target.value }))}
                    style={{ width: "100%", padding: "9px 10px", borderRadius: 9, border: "1.5px solid #AFA9EC", fontSize: 13, background: "white", color: "var(--color-text-primary)", boxSizing: "border-box", marginBottom: 10 }}/>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button onClick={() => setShowNewGoalForm(false)} style={{ flex: 1, padding: 10, borderRadius: 9, border: "1px solid #AFA9EC", background: "white", color: "#534AB7", cursor: "pointer", fontSize: 13 }}>Cancel</button>
                    <button onClick={addGoal} style={{ flex: 2, padding: 10, borderRadius: 9, border: "none", background: "#7F77DD", color: "white", fontWeight: 700, cursor: "pointer", fontSize: 13 }}>Add Goal</button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Step 3 — Mode */}
          {onboardStep === 3 && (
            <div>
              <h2 style={{ fontSize: 22, fontWeight: 700, marginBottom: 6, color: "var(--color-text-primary)" }}>Enforcement Mode</h2>
              <p style={{ color: "var(--color-text-secondary)", fontSize: 14, marginBottom: 28 }}>How strict should limits be?</p>
              {["strict","flexible"].map((m) => (
                <button key={m} onClick={() => setProfile((p) => ({ ...p, mode: m }))}
                  style={{ width: "100%", padding: "16px 20px", borderRadius: 14, border: `2px solid ${profile.mode === m ? "#1D9E75" : "var(--color-border-tertiary)"}`, background: profile.mode === m ? "#E1F5EE" : "var(--color-background-primary)", marginBottom: 12, cursor: "pointer", textAlign: "left" }}>
                  <div style={{ fontWeight: 700, fontSize: 15, color: profile.mode === m ? "#085041" : "var(--color-text-primary)", marginBottom: 4 }}>
                    {m === "strict" ? "Strict Mode" : "Flexible Mode"}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
                    {m === "strict" ? "Blocks spending above limits. Hard enforcement." : "Allows override with warning. Soft limits."}
                  </div>
                </button>
              ))}
            </div>
          )}

          <div style={{ display: "flex", gap: 12, marginTop: 32 }}>
            {onboardStep > 0 && (
              <button onClick={() => setOnboardStep((s) => s - 1)} style={{ flex: 1, padding: 14, borderRadius: 12, border: "1.5px solid var(--color-border-secondary)", background: "var(--color-background-primary)", fontSize: 15, color: "var(--color-text-primary)", cursor: "pointer" }}>Back</button>
            )}
            <button onClick={() => { if (onboardStep < 3) setOnboardStep((s) => s + 1); else { setScreen("dashboard"); showNotif("Profile saved! Welcome aboard.", "success"); } }}
              style={{ flex: 2, padding: 14, borderRadius: 12, border: "none", background: "#1D9E75", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>
              {onboardStep < 3 ? "Continue" : "Start Budgeting"}
            </button>
          </div>
        </div>
      )}

      {/* ── DASHBOARD ── */}
      {screen === "dashboard" && (
        <div style={{ paddingBottom: 100 }}>
          <div style={{ background: "linear-gradient(160deg, #04342C 0%, #0F6E56 100%)", padding: "28px 20px 80px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 24 }}>
              <div>
                <p style={{ color: "rgba(255,255,255,0.6)", fontSize: 12, margin: 0 }}>{today}</p>
                <p style={{ color: "white", fontSize: 13, fontWeight: 600, margin: "2px 0 0", fontFamily: "monospace" }}>{MOCK_ADDRESS}</p>
              </div>
              <button onClick={() => setScreen("settings")} style={{ background: "rgba(255,255,255,0.1)", border: "none", borderRadius: 10, padding: "8px 12px", color: "white", fontSize: 12, cursor: "pointer" }}>Settings</button>
            </div>
            <p style={{ color: "rgba(255,255,255,0.6)", fontSize: 13, margin: "0 0 4px" }}>Total Balance</p>
            <h1 style={{ color: "white", fontSize: 38, fontWeight: 800, margin: "0 0 4px", letterSpacing: -1 }}>₱{balances.totalBalance.toLocaleString()}</h1>
            <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 12, margin: 0 }}>cUSD on Celo</p>
          </div>

          <div style={{ margin: "-50px 16px 0", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {[
              { label: "Spendable today",  value: balances.spendableToday,   color: "#1D9E75" },
              { label: "Locked savings",   value: balances.lockedSavings,    color: "#7F77DD" },
              { label: "Reserved bills",   value: balances.reservedForBills, color: "#378ADD" },
              { label: "Emergency buffer", value: profile.emergencyBuffer,   color: "#BA7517" },
            ].map((item) => (
              <div key={item.label} style={{ background: "var(--color-background-primary)", borderRadius: 16, border: "0.5px solid var(--color-border-tertiary)", padding: 14 }}>
                <p style={{ fontSize: 11, color: "var(--color-text-secondary)", margin: "0 0 6px", lineHeight: 1.3 }}>{item.label}</p>
                <p style={{ fontSize: 20, fontWeight: 800, margin: 0, color: item.color }}>₱{item.value.toLocaleString()}</p>
              </div>
            ))}
          </div>

          <div style={{ padding: "20px 16px 0" }}>
            <div style={{ display: "flex", gap: 8, marginBottom: 20 }}>
              {[
                { label: "Log Expense", icon: "−", s: "log" },
                { label: "AI Coach",   icon: "G", action: fetchInsights },
                { label: "Payments",   icon: "→", s: "payments" },
                { label: "Goals",      icon: "◎", s: "goals" },
              ].map((a) => (
                <button key={a.label} onClick={() => a.action ? a.action() : setScreen(a.s)}
                  style={{ flex: 1, padding: "12px 4px", borderRadius: 12, border: "0.5px solid var(--color-border-tertiary)", background: "var(--color-background-primary)", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                  <span style={{ fontSize: a.icon === "G" ? 14 : 16, fontWeight: a.icon === "G" ? 800 : 400, color: "#1D9E75" }}>{a.icon}</span>
                  <span style={{ fontSize: 10, color: "var(--color-text-secondary)", fontWeight: 500, textAlign: "center" }}>{a.label}</span>
                </button>
              ))}
            </div>

            {/* Allocation + Budget bars together */}
            <h3 style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text-primary)", marginBottom: 4 }}>Budget This Month</h3>
            {/* Stacked allocation bar */}
            <div style={{ display: "flex", height: 6, borderRadius: 3, overflow: "hidden", gap: 1, marginBottom: 14 }}>
              {CATEGORIES.map((cat) => <div key={cat} style={{ flex: profile.allocation[cat], background: CAT_COLOR[cat], minWidth: 2 }}/>)}
            </div>
            {CATEGORIES.map((cat) => {
              const pct = budgets[cat] > 0 ? Math.min(100, (spend[cat] / budgets[cat]) * 100) : 0;
              return (
                <div key={cat} style={{ marginBottom: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 5 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <div style={{ width: 8, height: 8, borderRadius: "50%", background: CAT_COLOR[cat] }}/>
                      <span style={{ fontSize: 13, fontWeight: 600, color: "var(--color-text-primary)" }}>{CAT_LABEL[cat]}</span>
                      <span style={{ fontSize: 11, color: "var(--color-text-tertiary)", background: "var(--color-background-secondary)", padding: "1px 5px", borderRadius: 4 }}>{profile.allocation[cat]}%</span>
                    </div>
                    <span style={{ fontSize: 12, color: pct > 90 ? "#E24B4A" : "var(--color-text-secondary)" }}>
                      ₱{spend[cat].toLocaleString()} / ₱{Math.round(budgets[cat]).toLocaleString()}
                    </span>
                  </div>
                  <div style={{ height: 8, background: "var(--color-background-secondary)", borderRadius: 4, overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${pct}%`, background: pct > 90 ? "#E24B4A" : CAT_COLOR[cat], borderRadius: 4, transition: "width 0.5s" }}/>
                  </div>
                  <p style={{ fontSize: 11, color: "var(--color-text-tertiary)", marginTop: 3 }}>{pct.toFixed(0)}% used</p>
                </div>
              );
            })}

            <h3 style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text-primary)", marginBottom: 12, marginTop: 4 }}>Recent Activity</h3>
            {transactions.slice(0, 5).map((t) => (
              <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 0", borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: CAT_BG[t.category], display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: CAT_COLOR[t.category] }}>{t.category.slice(0,1).toUpperCase()}</span>
                </div>
                <div style={{ flex: 1 }}>
                  <p style={{ fontSize: 14, fontWeight: 500, margin: 0, color: "var(--color-text-primary)" }}>{t.label}</p>
                  <p style={{ fontSize: 11, color: "var(--color-text-tertiary)", margin: "2px 0 0" }}>{new Date(t.timestamp).toLocaleDateString("en-PH", { month: "short", day: "numeric" })} · {t.source}</p>
                </div>
                <span style={{ fontSize: 15, fontWeight: 700, color: "#E24B4A" }}>−₱{t.amount}</span>
              </div>
            ))}

            <button onClick={() => deposit(5000)} style={{ width: "100%", marginTop: 20, padding: 14, borderRadius: 12, border: "none", background: "#1D9E75", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>
              + Deposit cUSD
            </button>
          </div>
        </div>
      )}

      {/* ── LOG EXPENSE ── */}
      {screen === "log" && (
        <div style={{ padding: "24px 20px" }}>
          <button onClick={() => setScreen("dashboard")} style={{ background: "none", border: "none", color: "var(--color-text-secondary)", fontSize: 14, cursor: "pointer", marginBottom: 20, padding: 0 }}>← Back</button>
          <h2 style={{ fontSize: 22, fontWeight: 700, color: "var(--color-text-primary)", marginBottom: 4 }}>Log Expense</h2>
          <p style={{ color: "var(--color-text-secondary)", fontSize: 14, marginBottom: 28 }}>Record cash or external payment</p>
          <label style={{ fontSize: 13, color: "var(--color-text-secondary)", display: "block", marginBottom: 6 }}>Amount (₱)</label>
          <input type="number" placeholder="0.00" value={expenseForm.amount} onChange={(e) => setExpenseForm((f) => ({ ...f, amount: e.target.value }))}
            style={{ width: "100%", padding: 16, borderRadius: 12, border: "1.5px solid var(--color-border-secondary)", fontSize: 22, fontWeight: 700, color: "var(--color-text-primary)", background: "var(--color-background-primary)", boxSizing: "border-box", marginBottom: 20 }}/>
          <label style={{ fontSize: 13, color: "var(--color-text-secondary)", display: "block", marginBottom: 8 }}>Category</label>
          <div style={{ display: "flex", gap: 8, marginBottom: 20 }}>
            {CATEGORIES.map((cat) => (
              <button key={cat} onClick={() => setExpenseForm((f) => ({ ...f, category: cat }))}
                style={{ flex: 1, padding: "10px 4px", borderRadius: 10, border: `1.5px solid ${expenseForm.category === cat ? CAT_COLOR[cat] : "var(--color-border-tertiary)"}`, background: expenseForm.category === cat ? CAT_BG[cat] : "var(--color-background-primary)", cursor: "pointer", fontSize: 12, fontWeight: 600, color: expenseForm.category === cat ? CAT_COLOR[cat] : "var(--color-text-secondary)" }}>
                {CAT_LABEL[cat]}
              </button>
            ))}
          </div>
          <label style={{ fontSize: 13, color: "var(--color-text-secondary)", display: "block", marginBottom: 6 }}>Description</label>
          <input type="text" placeholder="e.g. Jollibee lunch" value={expenseForm.label} onChange={(e) => setExpenseForm((f) => ({ ...f, label: e.target.value }))}
            style={{ width: "100%", padding: 14, borderRadius: 12, border: "1.5px solid var(--color-border-secondary)", fontSize: 15, color: "var(--color-text-primary)", background: "var(--color-background-primary)", boxSizing: "border-box", marginBottom: 28 }}/>
          {expenseForm.amount && parseFloat(expenseForm.amount) > balances.spendableToday && (
            <div style={{ background: "#FAEEDA", borderRadius: 10, padding: "10px 14px", marginBottom: 16 }}>
              <p style={{ fontSize: 13, color: "#633806", margin: 0 }}>{profile.mode === "strict" ? "⚠ Will be blocked — exceeds daily limit" : `⚠ Exceeds daily limit (₱${balances.spendableToday} left)`}</p>
            </div>
          )}
          <button onClick={addExpense} style={{ width: "100%", padding: 16, borderRadius: 12, border: "none", background: "#1D9E75", color: "white", fontSize: 16, fontWeight: 700, cursor: "pointer" }}>Log Expense</button>
        </div>
      )}

      {/* ── AI INSIGHTS (Gemini) ── */}
      {screen === "insights" && (
        <div style={{ padding: "24px 20px", minHeight: "100vh" }}>
          <button onClick={() => setScreen("dashboard")} style={{ background: "none", border: "none", color: "var(--color-text-secondary)", fontSize: 14, cursor: "pointer", marginBottom: 20, padding: 0 }}>← Back</button>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: "#E6F1FB", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <span style={{ fontSize: 14, fontWeight: 800, color: "#4285F4" }}>G</span>
            </div>
            <h2 style={{ fontSize: 22, fontWeight: 700, color: "var(--color-text-primary)", margin: 0 }}>AI Coach</h2>
          </div>
          <p style={{ color: "var(--color-text-secondary)", fontSize: 13, marginBottom: 24 }}>Powered by Google Gemini 2.0 Flash · Free tier</p>

          {showKeyInput && (
            <div style={{ background: "var(--color-background-primary)", borderRadius: 16, border: "1.5px solid #4285F4", padding: 20, marginBottom: 20 }}>
              <p style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text-primary)", margin: "0 0 4px" }}>Enter Gemini API Key</p>
              <p style={{ fontSize: 12, color: "var(--color-text-secondary)", margin: "0 0 14px", lineHeight: 1.6 }}>
                Get a free key at <span style={{ color: "#4285F4", fontWeight: 600 }}>aistudio.google.com</span> → Get API key (no billing needed). Your key stays in the browser only.
              </p>
              <input type="password" placeholder="AIzaSy..." value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && saveKeyAndFetch()}
                style={{ width: "100%", padding: "12px 14px", borderRadius: 10, border: "1.5px solid var(--color-border-secondary)", fontSize: 14, background: "var(--color-background-secondary)", color: "var(--color-text-primary)", boxSizing: "border-box", fontFamily: "monospace", marginBottom: 12 }}/>
              <button onClick={saveKeyAndFetch} style={{ width: "100%", padding: 13, borderRadius: 10, border: "none", background: "#4285F4", color: "white", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>
                Save & Get Insights
              </button>
              <p style={{ fontSize: 11, color: "var(--color-text-tertiary)", textAlign: "center", margin: "10px 0 0" }}>Key is never sent to our servers</p>
            </div>
          )}

          {aiLoading && (
            <div style={{ background: "var(--color-background-secondary)", borderRadius: 16, padding: 32, textAlign: "center" }}>
              <div style={{ width: 32, height: 32, border: "3px solid #E6F1FB", borderTop: "3px solid #4285F4", borderRadius: "50%", margin: "0 auto 16px", animation: "spin 1s linear infinite" }}/>
              <p style={{ color: "var(--color-text-secondary)", fontSize: 14 }}>Gemini is analyzing your finances...</p>
            </div>
          )}

          {aiError && !aiLoading && (
            <div style={{ background: "#FCEBEB", borderRadius: 14, padding: 16, marginBottom: 16 }}>
              <p style={{ fontSize: 13, fontWeight: 700, color: "#791F1F", margin: "0 0 8px" }}>Error from Gemini</p>
              <p style={{ fontSize: 13, color: "#A32D2D", margin: "0 0 12px", lineHeight: 1.5 }}>{aiError}</p>
              <button onClick={() => { setShowKeyInput(true); setAiError(""); setKeyDraft(""); }} style={{ fontSize: 13, color: "#4285F4", background: "none", border: "none", cursor: "pointer", padding: 0, fontWeight: 600 }}>
                Update API key →
              </button>
            </div>
          )}

          {aiInsight && !aiLoading && (
            <div>
              <div style={{ background: "var(--color-background-primary)", borderRadius: 16, border: "0.5px solid var(--color-border-tertiary)", padding: 20, marginBottom: 14, lineHeight: 1.85, fontSize: 14, color: "var(--color-text-primary)", whiteSpace: "pre-wrap" }}>
                {aiInsight}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={fetchInsights} style={{ flex: 2, padding: 13, borderRadius: 10, border: "none", background: "#4285F4", color: "white", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>Refresh</button>
                <button onClick={() => { setShowKeyInput(true); setAiInsight(""); setKeyDraft(""); }} style={{ flex: 1, padding: 13, borderRadius: 10, border: "1px solid var(--color-border-secondary)", background: "var(--color-background-primary)", color: "var(--color-text-secondary)", fontSize: 13, cursor: "pointer" }}>Key</button>
              </div>
            </div>
          )}

          {!aiLoading && !aiInsight && !aiError && !showKeyInput && (
            <button onClick={fetchInsights} style={{ width: "100%", padding: 18, borderRadius: 14, border: "none", background: "#4285F4", color: "white", fontSize: 16, fontWeight: 700, cursor: "pointer" }}>
              Get AI Insights
            </button>
          )}

          <div style={{ marginTop: 28 }}>
            <p style={{ fontSize: 12, color: "var(--color-text-secondary)", fontWeight: 700, margin: "0 0 10px" }}>Context sent to Gemini</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {[
                { label: "Transactions", value: transactions.length },
                { label: "Goals tracked", value: profile.savingsGoals.length },
                { label: "Income", value: `₱${profile.income.toLocaleString()}` },
                { label: "Mode", value: profile.mode },
              ].map((s) => (
                <div key={s.label} style={{ background: "var(--color-background-secondary)", borderRadius: 10, padding: "10px 14px" }}>
                  <p style={{ fontSize: 11, color: "var(--color-text-secondary)", margin: "0 0 4px" }}>{s.label}</p>
                  <p style={{ fontSize: 15, fontWeight: 700, margin: 0, color: "var(--color-text-primary)" }}>{s.value}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── PAYMENTS ── */}
      {screen === "payments" && (
        <div style={{ padding: "24px 20px", paddingBottom: 100 }}>
          <button onClick={() => setScreen("dashboard")} style={{ background: "none", border: "none", color: "var(--color-text-secondary)", fontSize: 14, cursor: "pointer", marginBottom: 20, padding: 0 }}>← Back</button>
          <h2 style={{ fontSize: 22, fontWeight: 700, color: "var(--color-text-primary)", marginBottom: 4 }}>Scheduled Payments</h2>
          <p style={{ color: "var(--color-text-secondary)", fontSize: 14, marginBottom: 24 }}>Reserve funds for upcoming payments</p>
          <div style={{ background: "var(--color-background-primary)", borderRadius: 16, border: "0.5px solid var(--color-border-tertiary)", padding: 16, marginBottom: 24 }}>
            <h3 style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text-primary)", marginBottom: 14, marginTop: 0 }}>New Payment</h3>
            <input type="text" placeholder="Recipient address or label" value={paymentForm.recipient} onChange={(e) => setPaymentForm((f) => ({ ...f, recipient: e.target.value }))}
              style={{ width: "100%", padding: 12, borderRadius: 10, border: "1px solid var(--color-border-secondary)", fontSize: 14, marginBottom: 10, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" }}/>
            <div style={{ display: "flex", gap: 10, marginBottom: 10 }}>
              <input type="number" placeholder="Amount ₱" value={paymentForm.amount} onChange={(e) => setPaymentForm((f) => ({ ...f, amount: e.target.value }))}
                style={{ flex: 1, padding: 12, borderRadius: 10, border: "1px solid var(--color-border-secondary)", fontSize: 14, background: "var(--color-background-primary)", color: "var(--color-text-primary)" }}/>
              <input type="date" value={paymentForm.date} onChange={(e) => setPaymentForm((f) => ({ ...f, date: e.target.value }))}
                style={{ flex: 1, padding: 12, borderRadius: 10, border: "1px solid var(--color-border-secondary)", fontSize: 14, background: "var(--color-background-primary)", color: "var(--color-text-primary)" }}/>
            </div>
            <input type="text" placeholder="Label" value={paymentForm.label} onChange={(e) => setPaymentForm((f) => ({ ...f, label: e.target.value }))}
              style={{ width: "100%", padding: 12, borderRadius: 10, border: "1px solid var(--color-border-secondary)", fontSize: 14, marginBottom: 12, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" }}/>
            <button onClick={schedulePayment} style={{ width: "100%", padding: 12, borderRadius: 10, border: "none", background: "#378ADD", color: "white", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>
              Schedule & Reserve Funds
            </button>
          </div>
          <h3 style={{ fontSize: 14, fontWeight: 700, color: "var(--color-text-primary)", marginBottom: 12 }}>Upcoming</h3>
          {scheduledPayments.map((p) => (
            <div key={p.id} style={{ background: "var(--color-background-primary)", borderRadius: 14, border: "0.5px solid var(--color-border-tertiary)", padding: "14px 16px", marginBottom: 10, display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ width: 40, height: 40, borderRadius: 10, background: "#E6F1FB", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                <span style={{ color: "#378ADD", fontSize: 16 }}>→</span>
              </div>
              <div style={{ flex: 1 }}>
                <p style={{ fontSize: 14, fontWeight: 600, margin: 0, color: "var(--color-text-primary)" }}>{p.label || p.recipient}</p>
                <p style={{ fontSize: 12, color: "var(--color-text-tertiary)", margin: "2px 0 0" }}>{p.date} · {p.recipient}</p>
              </div>
              <div style={{ textAlign: "right" }}>
                <p style={{ fontSize: 15, fontWeight: 700, margin: 0, color: "var(--color-text-primary)" }}>₱{p.amount.toLocaleString()}</p>
                <span style={{ fontSize: 11, background: "#E1F5EE", color: "#085041", padding: "2px 6px", borderRadius: 4, fontWeight: 600 }}>{p.status}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── SAVINGS GOALS ── */}
      {screen === "goals" && (
        <div style={{ padding: "24px 20px", paddingBottom: 100 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
            <button onClick={() => setScreen("dashboard")} style={{ background: "none", border: "none", color: "var(--color-text-secondary)", fontSize: 14, cursor: "pointer", padding: 0 }}>← Back</button>
            <button onClick={() => { setShowNewGoalForm((v) => !v); setNewGoal({ label: "", target: "", deadline: "", saved: "" }); }}
              style={{ fontSize: 13, background: showNewGoalForm ? "#FCEBEB" : "#EEEDFE", color: showNewGoalForm ? "#A32D2D" : "#534AB7", border: "none", borderRadius: 8, padding: "7px 14px", cursor: "pointer", fontWeight: 700 }}>
              {showNewGoalForm ? "✕ Cancel" : "+ New Goal"}
            </button>
          </div>
          <h2 style={{ fontSize: 22, fontWeight: 700, color: "var(--color-text-primary)", margin: "8px 0 4px" }}>Savings Goals</h2>
          <p style={{ color: "var(--color-text-secondary)", fontSize: 14, marginBottom: 20 }}>Tap "Edit" on any card to rename or update</p>

          {/* New goal form */}
          {showNewGoalForm && (
            <div style={{ background: "#EEEDFE", borderRadius: 16, padding: 16, marginBottom: 20, border: "1.5px dashed #AFA9EC" }}>
              <p style={{ fontSize: 14, fontWeight: 700, color: "#3C3489", margin: "0 0 12px" }}>New Savings Goal</p>
              <input placeholder="Goal name (e.g. Laptop, Vacation)" value={newGoal.label} onChange={(e) => setNewGoal((n) => ({ ...n, label: e.target.value }))}
                style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: "1.5px solid #AFA9EC", fontSize: 14, background: "white", color: "var(--color-text-primary)", boxSizing: "border-box", marginBottom: 10 }}/>
              <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <div style={{ flex: 1 }}>
                  <p style={{ fontSize: 11, color: "#534AB7", margin: "0 0 4px" }}>Target ₱</p>
                  <input type="number" value={newGoal.target} onChange={(e) => setNewGoal((n) => ({ ...n, target: e.target.value }))}
                    style={{ width: "100%", padding: "9px 10px", borderRadius: 9, border: "1.5px solid #AFA9EC", fontSize: 14, background: "white", color: "var(--color-text-primary)", boxSizing: "border-box" }}/>
                </div>
                <div style={{ flex: 1 }}>
                  <p style={{ fontSize: 11, color: "#534AB7", margin: "0 0 4px" }}>Already saved ₱</p>
                  <input type="number" value={newGoal.saved} onChange={(e) => setNewGoal((n) => ({ ...n, saved: e.target.value }))}
                    style={{ width: "100%", padding: "9px 10px", borderRadius: 9, border: "1.5px solid #AFA9EC", fontSize: 14, background: "white", color: "var(--color-text-primary)", boxSizing: "border-box" }}/>
                </div>
              </div>
              <p style={{ fontSize: 11, color: "#534AB7", margin: "0 0 4px" }}>Deadline</p>
              <input type="date" value={newGoal.deadline} onChange={(e) => setNewGoal((n) => ({ ...n, deadline: e.target.value }))}
                style={{ width: "100%", padding: "9px 10px", borderRadius: 9, border: "1.5px solid #AFA9EC", fontSize: 13, background: "white", color: "var(--color-text-primary)", boxSizing: "border-box", marginBottom: 12 }}/>
              <button onClick={addGoal} style={{ width: "100%", padding: 13, borderRadius: 10, border: "none", background: "#7F77DD", color: "white", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>
                Add Goal
              </button>
            </div>
          )}

          {profile.savingsGoals.length === 0 && !showNewGoalForm && (
            <div style={{ textAlign: "center", padding: "48px 20px", color: "var(--color-text-tertiary)" }}>
              <p style={{ fontSize: 36, margin: "0 0 14px" }}>◎</p>
              <p style={{ fontSize: 14 }}>No savings goals yet. Add one above!</p>
            </div>
          )}

          {profile.savingsGoals.map((g) => {
            const pct = g.target > 0 ? Math.min(100, (g.saved / g.target) * 100) : 0;
            const remaining = g.target - g.saved;
            const daysLeft = Math.max(0, Math.round((new Date(g.deadline) - new Date()) / 86400000));
            const dailyNeeded = daysLeft > 0 ? remaining / daysLeft : 0;
            const isEditing = editingGoalId === g.id;

            return (
              <div key={g.id} style={{ background: "var(--color-background-primary)", borderRadius: 18, border: isEditing ? "1.5px solid #7F77DD" : "0.5px solid var(--color-border-tertiary)", padding: 20, marginBottom: 16, transition: "border 0.2s" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 14 }}>
                  <div style={{ flex: 1, marginRight: 10 }}>
                    {isEditing ? (
                      <input value={g.label} autoFocus onChange={(e) => updateGoalField(g.id, "label", e.target.value)}
                        style={{ fontSize: 16, fontWeight: 700, border: "none", borderBottom: "2px solid #7F77DD", background: "transparent", color: "var(--color-text-primary)", width: "100%", outline: "none", padding: "0 0 4px" }}/>
                    ) : (
                      <h3 style={{ fontSize: 16, fontWeight: 700, margin: "0 0 4px", color: "var(--color-text-primary)" }}>{g.label}</h3>
                    )}
                    <p style={{ fontSize: 12, color: "var(--color-text-tertiary)", margin: 0 }}>{daysLeft > 0 ? `${daysLeft} days left` : "Deadline passed"} · {g.deadline}</p>
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <div style={{ background: pct >= 100 ? "#E1F5EE" : "#EEEDFE", borderRadius: 8, padding: "5px 10px" }}>
                      <p style={{ fontSize: 13, fontWeight: 800, color: pct >= 100 ? "#0F6E56" : "#7F77DD", margin: 0 }}>{pct.toFixed(0)}%</p>
                    </div>
                    <button onClick={() => setEditingGoalId(isEditing ? null : g.id)}
                      style={{ background: isEditing ? "#E1F5EE" : "var(--color-background-secondary)", border: "none", borderRadius: 8, padding: "6px 10px", cursor: "pointer", fontSize: 12, color: isEditing ? "#085041" : "var(--color-text-secondary)", fontWeight: 700 }}>
                      {isEditing ? "Done" : "Edit"}
                    </button>
                  </div>
                </div>

                {/* Inline edit panel */}
                {isEditing && (
                  <div style={{ background: "var(--color-background-secondary)", borderRadius: 12, padding: 12, marginBottom: 14 }}>
                    <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                      <div style={{ flex: 1 }}>
                        <p style={{ fontSize: 11, color: "var(--color-text-tertiary)", margin: "0 0 4px" }}>Target ₱</p>
                        <input type="number" value={g.target} onChange={(e) => updateGoalField(g.id, "target", e.target.value)}
                          style={{ width: "100%", padding: "7px 9px", borderRadius: 8, border: "1px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" }}/>
                      </div>
                      <div style={{ flex: 1 }}>
                        <p style={{ fontSize: 11, color: "var(--color-text-tertiary)", margin: "0 0 4px" }}>Saved ₱</p>
                        <input type="number" value={g.saved} onChange={(e) => updateGoalField(g.id, "saved", e.target.value)}
                          style={{ width: "100%", padding: "7px 9px", borderRadius: 8, border: "1px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" }}/>
                      </div>
                    </div>
                    <p style={{ fontSize: 11, color: "var(--color-text-tertiary)", margin: "0 0 4px" }}>Deadline</p>
                    <input type="date" value={g.deadline} onChange={(e) => updateGoalField(g.id, "deadline", e.target.value)}
                      style={{ width: "100%", padding: "7px 9px", borderRadius: 8, border: "1px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box", marginBottom: 10 }}/>
                    <button onClick={() => deleteGoal(g.id)} style={{ width: "100%", padding: 9, borderRadius: 8, border: "none", background: "#FCEBEB", color: "#A32D2D", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>
                      Delete Goal
                    </button>
                  </div>
                )}

                <div style={{ height: 10, background: "var(--color-background-secondary)", borderRadius: 5, marginBottom: 10, overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${pct}%`, background: pct >= 100 ? "#1D9E75" : "linear-gradient(90deg, #534AB7, #7F77DD)", borderRadius: 5, transition: "width 0.7s ease" }}/>
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 10 }}>
                  <span style={{ color: "var(--color-text-secondary)" }}>Saved: <strong style={{ color: "var(--color-text-primary)" }}>₱{g.saved.toLocaleString()}</strong></span>
                  <span style={{ color: "var(--color-text-secondary)" }}>Target: <strong style={{ color: "var(--color-text-primary)" }}>₱{g.target.toLocaleString()}</strong></span>
                </div>

                {pct >= 100 ? (
                  <div style={{ background: "#E1F5EE", borderRadius: 10, padding: "8px 12px", marginBottom: 12 }}>
                    <p style={{ fontSize: 13, color: "#085041", margin: 0, fontWeight: 700 }}>Goal reached! 🎉</p>
                  </div>
                ) : (
                  <div style={{ background: "var(--color-background-secondary)", borderRadius: 10, padding: "8px 12px", marginBottom: 12 }}>
                    <p style={{ fontSize: 12, color: "var(--color-text-secondary)", margin: 0 }}>
                      ₱{remaining.toLocaleString()} remaining · save ₱{Math.round(dailyNeeded).toLocaleString()}/day
                    </p>
                  </div>
                )}

                <div style={{ display: "flex", gap: 8 }}>
                  {[500, 1000, 2000].map((amt) => (
                    <button key={amt} onClick={() => lockIntoGoal(g.id, amt)}
                      style={{ flex: 1, padding: "9px 4px", borderRadius: 9, border: "none", background: "#7F77DD", color: "white", fontWeight: 700, fontSize: 12, cursor: "pointer" }}>
                      +₱{amt >= 1000 ? `${amt/1000}k` : amt}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── SETTINGS ── */}
      {screen === "settings" && (
        <div style={{ padding: "24px 20px" }}>
          <button onClick={() => setScreen("dashboard")} style={{ background: "none", border: "none", color: "var(--color-text-secondary)", fontSize: 14, cursor: "pointer", marginBottom: 20, padding: 0 }}>← Back</button>
          <h2 style={{ fontSize: 22, fontWeight: 700, color: "var(--color-text-primary)", marginBottom: 24 }}>Settings</h2>
          <div style={{ background: "var(--color-background-primary)", borderRadius: 16, border: "0.5px solid var(--color-border-tertiary)", overflow: "hidden", marginBottom: 16 }}>
            {[
              { label: "Daily spending limit", value: `₱${profile.dailyLimit}`, action: () => { const v = prompt("New daily limit (₱):"); if (v) setProfile((p) => ({ ...p, dailyLimit: +v })); } },
              { label: "Enforcement mode", value: profile.mode.charAt(0).toUpperCase()+profile.mode.slice(1), action: () => setProfile((p) => ({ ...p, mode: p.mode === "strict" ? "flexible" : "strict" })) },
              { label: "Gemini API key", value: geminiKey ? "Set (••••" + geminiKey.slice(-4) + ")" : "Not set", action: () => { setScreen("insights"); setShowKeyInput(true); setKeyDraft(""); } },
            ].map((row, i) => (
              <button key={row.label} onClick={row.action} style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "16px 18px", border: "none", borderBottom: i < 2 ? "0.5px solid var(--color-border-tertiary)" : "none", background: "transparent", cursor: "pointer" }}>
                <span style={{ fontSize: 14, color: "var(--color-text-primary)" }}>{row.label}</span>
                <span style={{ fontSize: 13, color: "var(--color-text-secondary)", fontWeight: 500 }}>{row.value} ›</span>
              </button>
            ))}
          </div>
          <div style={{ background: "var(--color-background-secondary)", borderRadius: 12, padding: 12 }}>
            <p style={{ fontSize: 11, color: "var(--color-text-secondary)", fontWeight: 700, margin: "0 0 8px" }}>Smart Contract ABI</p>
            {BUDGET_VAULT_ABI.map((fn, i) => <div key={i} style={{ fontSize: 10, fontFamily: "monospace", color: "var(--color-text-tertiary)", lineHeight: 2 }}>{fn}</div>)}
          </div>
        </div>
      )}

      {/* ── Bottom Nav ── */}
      {["dashboard","log","insights","payments","goals"].includes(screen) && (
        <div style={{ position: "fixed", bottom: 0, left: "50%", transform: "translateX(-50%)", width: "100%", maxWidth: 420, background: "var(--color-background-primary)", borderTop: "0.5px solid var(--color-border-tertiary)", display: "flex", padding: "8px 0 16px" }}>
          {[
            { s: "dashboard", icon: "⌂",  label: "Home" },
            { s: "log",       icon: "−",  label: "Expense" },
            { s: "insights",  icon: "G",  label: "AI", action: fetchInsights },
            { s: "payments",  icon: "→",  label: "Pay" },
            { s: "goals",     icon: "◎",  label: "Goals" },
          ].map((n) => (
            <button key={n.s} onClick={() => n.action ? n.action() : setScreen(n.s)}
              style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 3, background: "none", border: "none", cursor: "pointer", padding: "6px 0" }}>
              <span style={{ fontSize: n.icon === "G" ? 14 : 18, fontWeight: n.icon === "G" ? 800 : 400, color: screen === n.s ? "#1D9E75" : "var(--color-text-tertiary)" }}>{n.icon}</span>
              <span style={{ fontSize: 10, color: screen === n.s ? "#1D9E75" : "var(--color-text-tertiary)", fontWeight: screen === n.s ? 700 : 400 }}>{n.label}</span>
            </button>
          ))}
        </div>
      )}

      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&display=swap');
        @keyframes spin { to { transform: rotate(360deg); } }
        @keyframes fadeIn { from { opacity:0; transform:translateX(-50%) translateY(-8px); } to { opacity:1; transform:translateX(-50%) translateY(0); } }
        * { -webkit-tap-highlight-color: transparent; }
        input:focus { outline: none; border-color: #1D9E75 !important; }
        button:active { opacity: 0.8; }
      `}</style>
    </div>
  );
}