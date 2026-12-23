
"use client";

import { useState } from "react";

export default function BudgetsPage() {
  const [budgets, setBudgets] = useState([]);

  const [form, setForm] = useState({
    category: "",
    limit: "",
    spent: "",
  });

  function handleSubmit(e) {
    e.preventDefault();

    const newBudget = {
      id: Date.now(),
      category: form.category,
      limit: Number(form.limit),
      spent: Number(form.spent),
    };

    setBudgets([...budgets, newBudget]);

    setForm({
      category: "",
      limit: "",
      spent: "",
    });
  }

  function deleteBudget(id) {
    setBudgets(budgets.filter((budget) => budget.id !== id));
  }

  return (
    <main className="budgets-page">
      <header className="budgets-header">
        <div>
          <h1>Budgets</h1>
          <p>Plan your spending and stay in control of your money.</p>
        </div>
      </header>

      <section className="budget-summary">
        <div className="budget-card">
          <p>Total Budget</p>
          <h2>
            KSh {budgets.reduce((sum, item) => sum + item.limit, 0).toLocaleString("en-KE")}
          </h2>
        </div>

        <div className="budget-card">
          <p>Total Spent</p>
          <h2>
            KSh {budgets.reduce((sum, item) => sum + item.spent, 0).toLocaleString("en-KE")}
          </h2>
        </div>

        <div className="budget-card">
          <p>Remaining</p>
          <h2>
            KSh {budgets.reduce((sum, item) => sum + item.limit - item.spent, 0).toLocaleString("en-KE")}
          </h2>
        </div>
      </section>

      <section className="budget-form-section">
        <h2>Create a Budget</h2>

        <form onSubmit={handleSubmit}>
          <label>Category</label>
          <input
            required
            placeholder="e.g. Food"
            value={form.category}
            onChange={(e) =>
              setForm({ ...form, category: e.target.value })
            }
          />

          <label>Monthly Limit (KSh)</label>
          <input
            required
            type="number"
            min="1"
            step="1"
            placeholder="e.g. 10000"
            value={form.limit}
            onChange={(e) =>
              setForm({ ...form, limit: e.target.value })
            }
          />

          <label>Amount Spent (KSh)</label>
          <input
            required
            type="number"
            min="0"
            step="1"
            placeholder="e.g. 2500"
            value={form.spent}
            onChange={(e) =>
              setForm({ ...form, spent: e.target.value })
            }
          />

          <button type="submit">Create Budget</button>
        </form>
      </section>

      <section className="budget-list">
        <h2>Your Budgets</h2>

        {budgets.length === 0 ? (
          <p>No budgets created yet.</p>
        ) : (
          budgets.map((budget) => {
            const percentage = (budget.spent / budget.limit) * 100;

            return (
              <div className="budget-item" key={budget.id}>
                <div className="budget-item-heading">
                  <h3>{budget.category}</h3>
                  <button onClick={() => deleteBudget(budget.id)}>
                    Delete
                  </button>
                </div>

                <p>
                  KSh {budget.spent.toLocaleString("en-KE")} spent of KSh{" "}
                  {budget.limit.toLocaleString("en-KE")}
                </p>

                <div className="budget-progress">
                  <div
                    style={{
                      width: `${Math.min(percentage, 100)}%`,
                    }}
                  />
                </div>

                <p>
                  {Math.round(percentage)}% used · KSh{" "}
                  {(budget.limit - budget.spent).toLocaleString("en-KE")} remaining
                </p>
              </div>
            );
          })
        )}
      </section>
    </main>
  );
}
