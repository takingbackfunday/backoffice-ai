import { ReviewWorkspace } from '@/components/review/review-workspace'

export default async function ReviewPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ item?: string }>
}) {
  const { id } = await params
  const { item } = await searchParams
  return <ReviewWorkspace key={`${id}:${item ?? ''}`} id={id} itemKey={item} />
}
