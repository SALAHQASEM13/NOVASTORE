import Link from "next/link";
import Image from "next/image";
import { db, catalogSchemaEnabled } from "@/lib/db";
import { notFound } from "next/navigation";

type RouteContext={params:Promise<{slug:string}>};
export const instant=false;

export default async function PublicStorePage({params}:RouteContext){
  const {slug}=await params;
  if(!catalogSchemaEnabled) notFound();
  const store=db.prepare(`
    SELECT id,owner_user_id AS ownerUserId,company_id AS companyId,store_name AS storeName,
      store_slug AS storeSlug,logo_url AS logoUrl,banner_url AS bannerUrl,description,
      business_type AS businessType,contact_email AS contactEmail,contact_phone AS contactPhone,
      address,country_code AS countryCode,city,shipping_policy AS shippingPolicy,
      return_policy AS returnPolicy,exchange_policy AS exchangePolicy,warranty_policy AS warrantyPolicy,status
    FROM seller_store_profiles WHERE store_slug=? COLLATE NOCASE
  `).get(slug) as Record<string,unknown>|undefined;
  if(!store||store.status!=="active")notFound();
  const products=db.prepare(`
    SELECT id,name,description,price,discount,images
    FROM products
    WHERE status='published' AND stock>0
      AND ((seller_id=? AND company_id IS NULL) OR (company_id=?))
    ORDER BY created_at DESC LIMIT 48
  `).all(store.ownerUserId,store.companyId) as Array<{id:string;name:string;description:string;price:number;discount:number;images:string}>;
  return <main dir="rtl" style={{maxWidth:1100,margin:"0 auto",padding:"24px",fontFamily:"Tajawal,Arial,sans-serif"}}>
    <Link href="/">← العودة إلى NOVA STORE</Link>
    {typeof store.bannerUrl==="string"&&store.bannerUrl&&<Image src={store.bannerUrl} alt="" width={1100} height={220} unoptimized style={{width:"100%",height:220,objectFit:"cover",borderRadius:16}} />}
    <header style={{display:"flex",gap:16,alignItems:"center",margin:"20px 0"}}>
      {typeof store.logoUrl==="string"&&store.logoUrl&&<Image src={store.logoUrl} alt="" width={96} height={96} unoptimized style={{width:96,height:96,borderRadius:16,objectFit:"cover"}} />}
      <div><h1>{String(store.storeName)}</h1><p>{String(store.description||"متجر موثوق على NOVA STORE.")}</p></div>
    </header>
    <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:16}}>
      {products.map(product=>{const images=JSON.parse(product.images||"[]") as string[];return <Link key={product.id} href={`/products/${product.id}`} style={{border:"1px solid #dbeafe",borderRadius:16,padding:12,color:"inherit",textDecoration:"none"}}>
        {images[0]&&<Image src={images[0]} alt={product.name} width={220} height={180} unoptimized style={{width:"100%",height:180,objectFit:"cover",borderRadius:12}} />}
        <h3>{product.name}</h3><p>{product.description}</p><strong>{product.price-(product.price*product.discount/100)} ₪</strong>
      </Link>})}
      {products.length===0&&<p>لا توجد منتجات متاحة حالياً.</p>}
    </section>
  </main>;
}
