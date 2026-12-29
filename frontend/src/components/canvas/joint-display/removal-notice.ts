import { toast } from 'sonner'
import { readDisplay } from '@/lib/joint-display'
import type { DisplayRemovalHandlers } from '../extensions/removed-displays'

/** Longer than the app's usual ten seconds: it is the one way back that says so. */
const NOTICE_MS = 20_000

const noticeId = (displayKey: string) => `joint-display-removed-${displayKey}`

/** #2075 — *Undo* after a joint display is taken off a Canvas (`extensions/removed-displays.ts`). */
export const displayRemovalNotice: DisplayRemovalHandlers = {
  onRemoved: ({ key, node }, undo) => {
    const title = readDisplay(node.attrs.display).title.trim()
    toast(title ? `Removed the joint display “${title}”.` : 'Removed the joint display.', {
      id: noticeId(key),
      description: 'What was written in it was kept only here.',
      duration: NOTICE_MS,
      action: { label: 'Undo', onClick: undo },
    })
  },
  onSettled: key => { toast.dismiss(noticeId(key)) },
}
