import { useCallback, useState, type ReactNode } from 'react'
import { useFreezeGuard } from '@/hooks/useFreezeGuard'
import {
  CodebookGuardContext, CodebookWarningContext, type CodebookChange, type CodebookGuard,
} from '@/lib/codebook-guard'
import CodebookFrozenWarningDialog from './CodebookFrozenWarningDialog'

/** The one mount of the frozen-codebook warning — see `lib/codebook-guard.ts`. */
export default function CodebookGuardProvider({ frozen, children }: {
  frozen: boolean
  children: ReactNode
}) {
  const { guard: ask, warnOpen, onProceed, onCancel, onClosed } = useFreezeGuard(frozen)
  const [change, setChange] = useState<CodebookChange>('add')
  const guard = useCallback<CodebookGuard>((what, proceed) => {
    setChange(what)
    ask(proceed)
  }, [ask])

  return (
    <CodebookGuardContext.Provider value={guard}>
      <CodebookWarningContext.Provider value={warnOpen}>
        {children}
        <CodebookFrozenWarningDialog
          open={warnOpen} change={change}
          onProceed={onProceed} onCancel={onCancel} onClosed={onClosed}
        />
      </CodebookWarningContext.Provider>
    </CodebookGuardContext.Provider>
  )
}
