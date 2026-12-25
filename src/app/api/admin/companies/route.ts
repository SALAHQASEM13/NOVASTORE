import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";

export async function GET() {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;

  const companies = db.prepare(`
    SELECT c.id, c.owner_user_id AS ownerUserId, c.legal_name AS legalName,
      c.trading_name AS tradingName, c.registration_number AS registrationNumber,
      c.business_activity AS businessActivity, c.verification_status AS verificationStatus,
      c.is_active AS active, c.review_reason AS reviewReason, c.created_at AS createdAt,
      u.name AS ownerName, u.email AS ownerEmail,
      (SELECT COUNT(*) FROM company_documents d WHERE d.company_id = c.id) AS documentsCount
    FROM companies c JOIN users u ON u.id = c.owner_user_id
    ORDER BY c.created_at DESC
  `).all() as Array<Record<string, string | number>>;
  const documents = db.prepare(`
    SELECT id, company_id AS companyId, document_type AS documentType,
      content_type AS contentType, byte_size AS byteSize, created_at AS createdAt
    FROM company_documents ORDER BY created_at DESC
  `).all();
  const locations = db.prepare(`
    SELECT id, company_id AS companyId, location_type AS type, name, address,
      country_code AS countryCode, city, location_verified AS locationVerified, is_active AS active
    FROM company_locations ORDER BY created_at ASC
  `).all();
  const limits = db.prepare(`
    SELECT user_id AS ownerUserId, tier, max_products AS maxProducts,
      max_images_per_product AS maxImagesPerProduct, max_employees AS maxEmployees,
      max_locations AS maxLocations
    FROM seller_limits
  `).all();
  const requests = db.prepare(`
    SELECT id, company_id AS companyId, product_id AS productId, requested_by AS requestedBy,
      change_json AS changes, status, review_reason AS reviewReason, created_at AS createdAt
    FROM product_change_requests WHERE status = 'pending' ORDER BY created_at ASC
  `).all() as Array<Record<string, string>>;
  return Response.json({ companies, documents, limits, locations, productApprovals: requests });
}
