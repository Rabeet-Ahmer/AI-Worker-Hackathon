**Live MCP URL:** `https://learn-mcp-step-05.rabeetdev.workers.dev/mcp`

# Step 05: Relational Databases and Normal Forms with Neon — Notes

## 1. Architecture Summary

- **Auth & Membership (Cloudflare D1 `AUTH_DB`):** Better Auth (`emailAndPassword`, `jwt()`, `organization()`, `@better-auth/mcp`, `@better-auth/cimd`) remains in D1 (`migrations/0001_better_auth.sql`). Every `/mcp` request verifies the Bearer JWT and re-checks `member` in `AUTH_DB` (`src/auth/context.ts`).
- **Business Data (Neon Postgres):** Replaced the Workers KV `NOTES` binding and notes tools with Neon Postgres via `pg` (`src/db/client.ts`), `DATABASE_URL` in `.dev.vars` / Wrangler secret, numbered SQL migrations in `db/migrations/` (`npm run db:migrate`), and three read-only MCP tools (`describe_schema`, `answer_business_question`, `compare_designs`).

---

## 2. Starting Point: `staging.flat_sales` and Its Anomalies

Migration `db/migrations/0001_staging_flat_sales.sql` loads 18 rows of Stockroom sales data (Dec 2025 – Nov 2026) into `staging.flat_sales` under demo company `org_demo_stockroom`. Because customer, product, category, and order facts all live in one flat table, it suffers from three classic anomalies:

1. **Update anomaly:** `Karachi Foods` (`orders@karachifoods.pk`) repeats `customer_city` on every order row. When newer orders (`ORD-2026-011`, `ORD-2026-014`) recorded `'Lahore'` without updating older rows, the flat table reported **4 rows in `'Karachi'`** and **2 rows in `'Lahore'`** for the exact same customer—splitting their revenue across two cities.
2. **Insert anomaly:** You cannot add a new product or customer to Stockroom until an order exists, because `order_ref`, `order_date`, `order_status`, `customer_name`, `customer_email`, and `customer_city` are all `NOT NULL` on the same row.
3. **Delete anomaly:** Deleting order rows removes the only standalone copy of product or customer metadata stored on those rows (for example, deleting standalone `SPC-003` orders removes `'Red Chilli Powder 5kg'` and its unit price as standalone searchable records).

---

## 3. Step-by-Step Normalization Walkthrough

### First Normal Form (1NF) — `db/migrations/0002_first_normal_form.sql`

- **Rule:** Every cell must hold a single atomic value (no repeating groups or comma-separated lists), and every row must have a primary key.
- **Columns that broke 1NF in `staging.flat_sales`:**
  - `product_sku`, `product_name`, `category_name`, `quantity`, and `unit_price` in `ORD-2026-004` (`'GRN-001, OIL-002'`, `'5, 4'`) and `ORD-2026-009` (`'SPC-003, PUL-004'`, `'4, 3'`) packed multiple items into single cells.
- **Fix:** Created `staging.sales_1nf` with composite `PRIMARY KEY (org_id, order_ref, line_number)`, typed `quantity INTEGER` and `unit_price NUMERIC(12, 2)`, and expanded multi-product cells using `unnest(string_to_array(...)) WITH ORDINALITY` into **20** atomic rows.

### Second Normal Form (2NF) — `db/migrations/0003_second_normal_form.sql`

- **Rule:** When a table has a composite primary key, every non-key column must depend on the **entire** key, not just part of it.
- **Columns that broke 2NF in `staging.sales_1nf`:**
  - With primary key `(org_id, order_ref, line_number)`, the columns `order_date`, `order_status`, `customer_name`, `customer_email`, and `customer_city` depend only on `(org_id, order_ref)`—not on `line_number`.
- **Fix:** Split `staging.sales_1nf` into:
  - `staging.orders_2nf` (`PRIMARY KEY (org_id, order_ref)` — **17** order rows)
  - `staging.order_lines_2nf` (`PRIMARY KEY (org_id, order_ref, line_number)` — **20** line rows, referencing `staging.orders_2nf(org_id, order_ref)`)

### Third Normal Form (3NF) — `db/migrations/0004_third_normal_form.sql`

- **Rule:** No non-key column may depend on another non-key column (no transitive dependencies); each fact lives once in the table it describes.
- **Columns that broke 3NF in `staging.orders_2nf` and `staging.order_lines_2nf`:**
  - In `staging.orders_2nf`: `customer_name` and `customer_city` depend on `customer_email`, not on `order_ref`.
  - In `staging.order_lines_2nf`: `product_name` and `category_name` depend on `product_sku`, not on `(order_ref, line_number)`.
- **Fix:** Created five normalized tables in `public` with `org_id` in every primary key and composite foreign key, plus `NOT NULL`, `UNIQUE`, and `CHECK` constraints:
  - `public.customers`: `PRIMARY KEY (org_id, customer_id)`, `UNIQUE (org_id, email)` (**5** rows; resolves the conflicting city for `Karachi Foods` to one authoritative `'Lahore'`)
  - `public.categories`: `PRIMARY KEY (org_id, category_id)`, `UNIQUE (org_id, name)` (**5** rows)
  - `public.products`: `PRIMARY KEY (org_id, product_id)`, `UNIQUE (org_id, sku)`, `FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)`, `CHECK (catalog_price >= 0)` (**6** rows)
  - `public.orders`: `PRIMARY KEY (org_id, order_id)`, `UNIQUE (org_id, order_ref)`, `FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)`, `CHECK (status IN ('pending', 'confirmed', 'shipped', 'delivered', 'cancelled'))` (**17** rows)
  - `public.order_items`: `PRIMARY KEY (org_id, order_id, line_number)`, `FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id) ON DELETE CASCADE`, `FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)`, `CHECK (quantity > 0)`, `CHECK (unit_price >= 0)`, `line_total GENERATED ALWAYS AS (quantity * unit_price) STORED` (**20** rows)

### Why `unit_price` Is Kept on `public.order_items` on Purpose

Storing `unit_price` on `order_items` alongside `products.catalog_price` deliberately breaks strict 3NF as a **point-in-time historical snapshot**. In our dataset, `Basmati Rice 25kg` (`GRN-001`) sold for `4200.00` PKR on `ORD-2025-101` (`2025-12-05`) before its `catalog_price` rose to `4500.00` PKR. Keeping `unit_price` on `order_items` ensures past invoices and revenue reports never change when catalog prices are updated.

---

## 4. Entity-Relationship Diagram (3NF `public` Schema)

```mermaid
erDiagram
  customers {
    text org_id PK
    text customer_id PK
    text name
    text email UK
    text city
    timestamptz created_at
  }

  categories {
    text org_id PK
    text category_id PK
    text name UK
  }

  products {
    text org_id PK
    text product_id PK
    text category_id FK
    text sku UK
    text name
    numeric catalog_price
    timestamptz created_at
  }

  orders {
    text org_id PK
    text order_id PK
    text customer_id FK
    text order_ref UK
    date order_date
    text status
    timestamptz created_at
  }

  order_items {
    text org_id PK
    text order_id PK,FK
    integer line_number PK
    text product_id FK
    integer quantity
    numeric unit_price
    numeric line_total
  }

  customers ||--o{ orders : "places (org_id, customer_id)"
  categories ||--o{ products : "groups (org_id, category_id)"
  orders ||--|{ order_items : "contains (org_id, order_id)"
  products ||--o{ order_items : "sold_in (org_id, product_id)"
```

---

## 5. Tenant Isolation & Seeding

- Every row carries `org_id`, every primary key begins with `org_id`, and every foreign key is a composite key `(org_id, <fk_id>)`, so Postgres structurally prevents one company's row from referencing another company's record.
- All three MCP tools (`describe_schema`, `answer_business_question`, `compare_designs`) derive `orgId` solely from `requireVerifiedAuthContext()` (verified JWT + live D1 membership check) and bind it as `$1`.
- Sample data is seeded under `org_demo_stockroom`; copy it into any signed-in company with:

```bash
npm run db:seed -- <your-org-id>
```
