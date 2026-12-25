import TrackingView from "./tracking-view";

type PageProps = {
  params: Promise<{ orderId: string }>;
};

export const instant = false;

export default async function OrderTrackingPage({ params }: PageProps) {
  const { orderId } = await params;
  return <TrackingView orderId={orderId} />;
}
