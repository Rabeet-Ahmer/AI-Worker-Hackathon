import { Client } from "pg";
import { requireVar } from "./env-loader.ts";

const DEMO_ORG_ID = "org_demo_stockroom";

async function seedCompany(targetOrgId: string): Promise<void> {
  const databaseUrl = requireVar(
    "DATABASE_URL",
    "Set the owner-role Neon connection string in .dev.vars or export DATABASE_URL in your shell.",
  );
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO staging.flat_sales (
         org_id, order_ref, order_date, order_status,
         customer_name, customer_email, customer_city,
         product_sku, product_name, category_name,
         quantity, unit_price, line_total
       )
       SELECT
         $1, order_ref, order_date, order_status,
         customer_name, customer_email, customer_city,
         product_sku, product_name, category_name,
         quantity, unit_price, line_total
       FROM staging.flat_sales f
       WHERE f.org_id = $2
         AND NOT EXISTS (
           SELECT 1 FROM staging.flat_sales existing
           WHERE existing.org_id = $1 AND existing.order_ref = f.order_ref AND existing.product_sku = f.product_sku
         )`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.categories (org_id, category_id, name)
       SELECT $1, category_id, name
       FROM public.categories
       WHERE org_id = $2
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.products (org_id, product_id, category_id, sku, name, catalog_price)
       SELECT $1, product_id, category_id, sku, name, catalog_price
       FROM public.products
       WHERE org_id = $2
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city
       FROM public.customers
       WHERE org_id = $2
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_ref, order_date, status)
       SELECT $1, order_id, customer_id, order_ref, order_date, status
       FROM public.orders
       WHERE org_id = $2
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
       SELECT $1, order_id, line_number, product_id, quantity, unit_price
       FROM public.order_items
       WHERE org_id = $2
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query("COMMIT");
    console.log(`Seeded Stockroom sample sales data into company "${targetOrgId}".`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

const targetOrgId = process.argv[2]?.trim();
if (!targetOrgId) {
  console.error("Usage: npm run db:seed -- <your-org-id>");
  process.exit(1);
}

seedCompany(targetOrgId).catch((error) => {
  console.error("Seed failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
