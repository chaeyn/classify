export function CompactTitle({ title }: { title: string }) {
  const last = title.lastIndexOf(' / ')
  if (last < 1 || last + 3 >= title.length) return <>{title}</>
  const parent = title.lastIndexOf(' / ', last - 1)
  const split = (parent > 0 ? parent : last) + 3
  return (
    <span className="compact-title">
      <span>{title.slice(0, split)}</span>
      <span>{title.slice(split)}</span>
    </span>
  )
}
