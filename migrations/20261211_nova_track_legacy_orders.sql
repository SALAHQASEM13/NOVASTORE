WITH classified_items AS (
  SELECT
    oi.id AS order_item_id,
    oi.order_id,
    CASE
      WHEN p.company_id IS NOT NULL THEN 'company'
      WHEN p.seller_id IS NOT NULL THEN 'seller'
      ELSE 'platform'
    END AS vendor_type,
    CASE WHEN p.company_id IS NULL THEN p.seller_id ELSE NULL END AS seller_id,
    p.company_id,
    CASE
      WHEN p.company_id IS NOT NULL THEN c.trading_name
      WHEN p.seller_id IS NOT NULL THEN COALESCE(NULLIF(TRIM(p.seller_name), ''), u.name)
      ELSE COALESCE(NULLIF(TRIM(p.seller_name), ''), 'NOVA STORE')
    END AS vendor_name,
    COALESCE(o.shipping_city, '') AS delivery_city
  FROM order_items oi
  JOIN orders o ON o.id = oi.order_id
  JOIN products p ON p.id = oi.product_id
  LEFT JOIN users u ON u.id = p.seller_id
  LEFT JOIN companies c ON c.id = p.company_id
),
unlinked_vendor_groups AS (
  SELECT
    ci.order_id,
    ci.vendor_type,
    ci.seller_id,
    ci.company_id,
    MIN(ci.vendor_name) AS vendor_name,
    MIN(ci.delivery_city) AS delivery_city
  FROM classified_items ci
  WHERE NOT EXISTS (
    SELECT 1
    FROM order_shipment_items si
    WHERE si.order_item_id = ci.order_item_id
  )
  GROUP BY
    ci.order_id,
    ci.vendor_type,
    ci.seller_id,
    ci.company_id
)
INSERT INTO order_shipments (
  id,
  order_id,
  vendor_type,
  seller_id,
  company_id,
  vendor_name,
  status,
  shipping_fee,
  shipping_fee_status,
  carrier_name,
  tracking_number,
  carrier_tracking_url,
  parcel_status,
  delivery_city,
  parcel_status_changed_at
)
SELECT
  lower(hex(randomblob(16))),
  groups.order_id,
  groups.vendor_type,
  groups.seller_id,
  groups.company_id,
  groups.vendor_name,
  'confirmed',
  0,
  'pending',
  '',
  '',
  '',
  'awaiting_preparation',
  groups.delivery_city,
  CURRENT_TIMESTAMP
FROM unlinked_vendor_groups AS groups
WHERE NOT EXISTS (
  SELECT 1
  FROM order_shipments s
  WHERE s.order_id = groups.order_id
    AND s.vendor_type = groups.vendor_type
    AND s.seller_id IS groups.seller_id
    AND s.company_id IS groups.company_id
);

WITH classified_items AS (
  SELECT
    oi.id AS order_item_id,
    oi.order_id,
    CASE
      WHEN p.company_id IS NOT NULL THEN 'company'
      WHEN p.seller_id IS NOT NULL THEN 'seller'
      ELSE 'platform'
    END AS vendor_type,
    CASE WHEN p.company_id IS NULL THEN p.seller_id ELSE NULL END AS seller_id,
    p.company_id
  FROM order_items oi
  JOIN products p ON p.id = oi.product_id
)
INSERT INTO order_shipment_items (shipment_id, order_item_id)
SELECT s.id, ci.order_item_id
FROM classified_items ci
JOIN order_shipments s
  ON s.order_id = ci.order_id
  AND s.vendor_type = ci.vendor_type
  AND s.seller_id IS ci.seller_id
  AND s.company_id IS ci.company_id
WHERE NOT EXISTS (
  SELECT 1
  FROM order_shipment_items existing
  WHERE existing.order_item_id = ci.order_item_id
);
