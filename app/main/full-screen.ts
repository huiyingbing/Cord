interface Win {
  isFullScreen(): boolean
  on(event: 'resize' | 'enter-full-screen' | 'leave-full-screen', listener: () => void): unknown
}

export function watchFullScreen(win: Win, tell: (on: boolean) => void): void {
  let last = win.isFullScreen()
  const check = () => {
    const now = win.isFullScreen()
    if (now !== last) tell((last = now))
  }
  win.on('resize', check)
  win.on('enter-full-screen', check)
  win.on('leave-full-screen', check)
}
