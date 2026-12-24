import { ReviewWorkspace } from '@/components/review/review-workspace'

export default async function ReviewPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ item?: string; confirm?: string }>
}) {
  const { id } = await params
  const { item, confirm } = await searchParams
  return <ReviewWorkspace key={`${id}:${item ?? ''}:${confirm ?? ''}`} id={id} itemKey={item} confirmationId={confirm} />
}
