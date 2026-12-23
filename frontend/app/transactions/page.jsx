
"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useAuth, canCreate, canModifyRecord } from "../lib/auth";
import { LogoutButton } from "../components/LogoutButton";

const API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/transactions";

export default function TransactionsPage() {
  const { isAuthenticated, loading: authLoading, apiFetch, user } = useAuth();
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    type: "income",
    description: "",
    category: "",
    amount: "",
  });
  const router = useRouter();

  const fetchTransactions = useCallback(async () => {
    try {
      const response = await apiFetch(API);
      if (!response.ok) throw new Error("Unable to load transactions");

      const data = await response.json();
      setTransactions(data.transactions);
      setError("");
    } catch (err) {
      setError(err.message || "Failed to load transactions");
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    fetchTransactions();
  }, [fetchTransactions]);

  // Redirect to login if not authenticated (once auth state is known)
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      router.push("/login");
    }
  }, [authLoading, isAuthenticated, router]);

  if (authLoading) {
    return (
      <main className="transactions-page">
        <p>Loading...</p>
      </main>
    );
  }
  if (!isAuthenticated) {
    return null;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setSuccess("");

    // Clear client-side validation with a visible message instead of
    // relying only on the browser's native tooltip (which looks like
    // "nothing happened" when a field is empty).
    if (!form.description || !form.category || !form.amount) {
      setError("Please fill in description, category and amount.");
      return;
    }

    const amount = Number(form.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError("Amount must be a positive number.");
      return;
    }

    setSubmitting(true);
    try {
      const response = await apiFetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          amount,
        }),
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.message || "Failed to save transaction");

      setSuccess("Transaction saved successfully.");
      setForm({
        type: "income",
        description: "",
        category: "",
        amount: "",
      });

      loadTransactions();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function deleteTransaction(id) {
    if (!window.confirm("Delete this transaction?")) return;

    try {
      const response = await apiFetch(`${API}/${id}`, {
        method: "DELETE",
      });

      if (!response.ok) throw new Error("Could not delete transaction");

      loadTransactions();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <main className="transactions-page">
      <h1>Transactions</h1>
      <p>Manage your income and expenses.</p>
      <LogoutButton />

      {canCreate(user) && (
        <form className="transaction-form" onSubmit={handleSubmit}>
          <h2>Add Transaction</h2>

          {error && <p className="error-message">{error}</p>}
          {success && <p className="success-message">{success}</p>}

          <label>Transaction Type</label>
          <select
            value={form.type}
            onChange={(e) => setForm({ ...form, type: e.target.value })}
          >
            <option value="income">Income</option>
            <option value="expense">Expense</option>
          </select>

          <label>Description</label>
          <input
            required
            placeholder="e.g. Salary"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />

          <label>Category</label>
          <input
            required
            placeholder="e.g. Business"
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}
          />

          <label>Amount (KES)</label>
          <input
            required
            type="number"
            min="1"
            step="1"
            placeholder="Enter amount"
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
          />

          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting ? "Saving..." : "Save Transaction"}
          </button>
        </form>
      )}

      <section className="transaction-list">
        <h2>Transaction History</h2>

        {loading ? (
          <p>Loading transactions...</p>
        ) : transactions.length === 0 ? (
          <p>No transactions recorded yet.</p>
        ) : (
          transactions.map((item) => (
            <div className="transaction" key={item.id}>
              <div>
                <h3>{item.description}</h3>
                <p>{item.category} · {item.type}</p>
              </div>

              <strong className={item.type}>
                {item.type === "income" ? "+" : "-"}
                KSh {item.amount.toLocaleString("en-KE")}
              </strong>

              {canModifyRecord(user, item) && (
                <button onClick={() => deleteTransaction(item.id)}>
                  Delete
                </button>
              )}
            </div>
          ))
        )}
      </section>
    </main>
  );
}
