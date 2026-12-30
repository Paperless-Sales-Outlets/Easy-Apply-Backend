-- Staff accounts are intentionally not seeded here: a SQL file cannot tell a
-- hosted database from a local one. For local demo accounts run `npm run db:setup`
-- (see docs/PASSWORD_ROTATION.md).

-- Seed Products Catalog
INSERT INTO products (id, product_id, name, category, service_type, speed, monthly_price, installation_fee, popular, status, description)
VALUES 
  ('fibre-300', 'PRD-FIBRE-300', '300 Mbps Fibre Broadband', 'Fibre Broadband', 'Fibre', '300 Mbps', 6990.00, 2500.00, true, 'active', 'Ultra-fast Fibre connection for seamless streaming, gaming, and smart home connectivity.'),
  ('fibre-500', 'PRD-FIBRE-500', '500 Mbps Fibre Broadband', 'Fibre Broadband', 'Fibre', '500 Mbps', 8990.00, 2500.00, false, 'active', 'Gigabit-class speed for heavy multi-user environments and cloud workstations.'),
  ('fibre-100', 'PRD-FIBRE-100', '100 Mbps Fibre Starter', 'Fibre Broadband', 'Fibre', '100 Mbps', 4490.00, 2500.00, true, 'active', 'High-speed unlimited broadband ideal for work-from-home and HD entertainment.'),
  ('lte-anytime', 'PRD-LTE-ANYTIME', 'LTE 4G Anytime 150GB', '4G LTE', 'LTE', 'Up to 50 Mbps', 3200.00, 1500.00, false, 'active', 'Reliable 4G wireless broadband router with anytime quota.'),
  ('peo-tv-hd', 'PRD-PEOTV-HD', 'PEO TV Entertainment HD', 'PEO TV', 'PEOTV', 'HD Streaming', 1850.00, 1000.00, true, 'active', '140+ Channels, Rewind TV, Video on Demand, and full HD digital clarity.')
ON CONFLICT (id) DO NOTHING;

-- Seed Sample Active Connection for customer lookup testing
INSERT INTO connections (telephone, account_no, full_name, nic, contact_no, address_line1, address_line2, customer_type, email)
VALUES ('0701234567', 'SLT-2024-00847', 'Janith Perera', '199012345678', '0701234567', '42, Galle Road', 'Colombo 03', 'home', 'janithperera@email.com')
ON CONFLICT (telephone) DO NOTHING;

