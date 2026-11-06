/** Bound one collector step so a stalled host dependency cannot freeze the plugin forever. */
export function withDeadline<T>(work: Promise<T>, milliseconds: number, message: string): Promise<T> {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return work
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(message)
      error.name = 'TimeoutError'
      reject(error)
    }, milliseconds)
    work.then(value => { clearTimeout(timer); resolve(value) }, error => { clearTimeout(timer); reject(error) })
  })
}
