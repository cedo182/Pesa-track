
"use client";

import { useEffect, useState } from "react";

const API = "/api/transactions";

export default function TransactionsPage() {
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState({
    type: "income",
    description: "",
    category: "",
    amount: "",
  });

  async function loadTransactions() {
    try {
      const response = await fetch(API, {
        credentials: "include",
      });
      if (!response.ok) throw new Error("Unable to load transactions");

      const data = await response.json();
      setTransactions(data.transactions);
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTransactions();
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();

    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          ...form,
          amount: Number(form.amount),
        }),
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.message);

      setForm({
        type: "income",
        description: "",
        category: "",
        amount: "",
      });

      loadTransactions();
    } catch (err) {
      setError(err.message);
    }
  }

  async function deleteTransaction(id) {
    if (!window.confirm("Delete this transaction?")) return;

    try {
      const response = await fetch(`${API}/${id}`, {
        method: "DELETE",
        credentials: "include",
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

      <form className="transaction-form" onSubmit={handleSubmit}>
        <h2>Add Transaction</h2>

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

        <button type="submit">Save Transaction</button>
      </form>

      {error && <p className="error-message">{error}</p>}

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

              <button onClick={() => deleteTransaction(item.id)}>
                Delete
              </button>
            </div>
          ))
        )}
      </section>
    </main>
  );
}
