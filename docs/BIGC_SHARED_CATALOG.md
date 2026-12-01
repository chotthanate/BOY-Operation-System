# Shared ordering catalog rollout

The UI can search and link an existing master item before saving a menu entry.
The prepared-fruit form is enabled only when the authorized context reports
`shared_order_catalog: true`. The receiving picker refreshes the branch menu
even if the separate order-round request fails.

## Production cutover

Pending: Supabase MCP did not return live menu rows or accept read-only probes.
Do not run the SQL as a blind deployment.

1. Compare both live menus by product key, and review duplicate display names
   across unique keys and differing handling modes, units, or mappings.
2. Check the installed RPC function definitions against the guarded anchors in
   [the pending SQL](../supabase/pending/bigc_shared_order_catalog.sql).
3. Preview the data merge and verify the preserved branch return defaults and
   stock flags. Production row access and financial history must not change.
4. Apply the migration, record the server migration version in the repository,
   and verify menu publication in both directions, stale-write rejection,
   staff permissions, and a synthetic Usable Weight receipt with rollback.

The private catalog is authoritative; existing branch settings are read
projections that still provide stock switches and each branch's return defaults.
The migration stores the pre-cutover settings snapshots and does not rewrite
orders, receipts, or drafts. Unmapped entries belong to the shared ordering menu
but are not new inventory SKUs in `M_สินค้า`.

For a future Lotus rollout, configure its actual ordering route and permissions
first. Then enroll the branch using
`boy_central_private.enroll_order_catalog_branch(branch_id, 'retail-ordering')`.
Enrollment uses the template of return defaults and does not copy stock flags.

Fixture test:
`PGLITE_MODULE=/path/to/pglite/dist/index.cjs node tests/bigc-shared-order-catalog.postgres.cjs`.
