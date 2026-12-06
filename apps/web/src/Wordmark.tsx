export function Mark({ size }: { size: number }) {
  return <img className="mark" src="/favicon.svg" width={size} height={size} alt="" />
}

export function Wordmark() {
  return (
    <span className="wordmark">
      <Mark size={26} />
      Imagery
    </span>
  )
}
