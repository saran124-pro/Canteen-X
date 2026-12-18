# CanteenX 🍽️

**Order now, collect with your token.**  
CanteenX is a full-stack college canteen pre-ordering and kitchen management web application built with **Node.js, Express, Supabase (PostgreSQL), and Vanilla HTML/CSS/JavaScript**, deployed on **Vercel**.

---

## 🌐 Live Links

* **Student App:** https://canteen-x-chi.vercel.app
* **Staff Dashboard:** https://canteen-x-chi.vercel.app/staff.html
* **Past Orders & Revenue:** https://canteen-x-chi.vercel.app/past-orders.html

---

## ✨ Features

### Student Portal
* **Authentication:** Student registration and login using hashed passwords (`bcryptjs`) and JWT tokens.
* **Live Menu & Category Filters:** Browse items by category (`Breakfast`, `Snacks`, `Meals`, `Drinks`, etc.) with real-time `Available` / `Sold Out` status.
* **Cart & Tamper-Proof Checkout:** Server calculates order totals from database prices and blocks sold-out items.
* **Token & 4-Digit Pickup PIN:** Each order generates an auto-incrementing **Token #** and a random **4-digit Pickup PIN** for secure counter pickup.
* **Live Order Tracking:** Automatic status updates (`New → Preparing → Ready → Collected / Rejected`).
* **My Orders History:** Logged-in students can view all recent orders, active pickup PINs, and track any active order in one click.
* **Responsive & Theme-Aware:** Works cleanly on mobile and desktop with automatic Light/Dark mode.

### Staff Dashboard & Analytics
* **Role-Based Staff Login:** Protected staff portal using JWT authorization.
* **Live Order Queue:** Accept new orders, mark them ready, or reject orders.
* **Pickup PIN Verification:** Staff must enter the student's 4-digit PIN (verified server-side; never exposed in staff API responses) to confirm collection.
* **Live Menu Control:** Toggle any food item between `Available` and `Sold Out` in one click.
* **Past Orders & Revenue Summary:** Displays **Total Revenue** (collected orders only), **Today's Revenue**, **Completed vs. Rejected counts**, plus search by token number and status filtering.

---

## 🛠️ Tech Stack

* **Frontend:** HTML5, CSS3, Vanilla JavaScript
* **Backend:** Node.js, Express.js, `jsonwebtoken`, `bcryptjs`, `cors`
* **Database:** Supabase (PostgreSQL via `@supabase/supabase-js`)
* **Deployment:** Vercel (Static CDN for `public/` + Serverless Function via `api/index.js`)

---

## 📁 Project Structure

```text
CAnteenx/
├── api/
│   └── index.js            # Vercel serverless entry point
├── public/
│   ├── images/             # Food photos and favicon
│   ├── app.js              # Student app logic
│   ├── index.html          # Student ordering & tracking UI
│   ├── past-orders.html    # Staff order history & revenue summary
│   ├── staff.html          # Staff live dashboard
│   └── style.css           # Shared responsive light/dark styles
├── .env                    # Environment variables (ignored by git)
├── .gitignore
├── package.json
├── server.js               # Express REST API & Supabase integration
├── test.mjs                # Automated end-to-end API test suite
└── vercel.json             # Vercel API route rewrites
