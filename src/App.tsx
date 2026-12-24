import { getCurrentWebview } from '@tauri-apps/api/webview'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { Button } from './components/Button'
import { Dialog } from './components/Dialog'
import { PullToRefresh } from './components/PullToRefresh'
import { Toasts } from './components/Toasts'
import { HighlightsView } from './highlights/HighlightsView'
import { api, events, subscribeAll, toAppError } from './lib/ipc'
import {
  isAndroid,
  leaveApp,
  useBackGesture,
  useStorageAccess,
  useSystemBars,
} from './lib/platform'
import { handleWindowShortcut, isRefreshShortcut } from './lib/window'
import { addBookFiles } from './library/actions'
import { BookDetailsSheet } from './library/BookDetailsSheet'
import { DeleteBooksDialog } from './library/DeleteBooksDialog'
import { indexPendingBooks } from './library/indexer'
import { LibraryView } from './library/LibraryView'
import { Onboarding } from './library/Onboarding'
import { OpeningCoverLayer } from './reader/OpeningCover'
import { ReaderView } from './reader/ReaderView'
import { SettingsSheet } from './settings/SettingsSheet'
import { useApp } from './state/app'
import { useLibrary } from './state/library'
import { refresh } from './state/refresh'
import { useStats } from './state/stats'
import { followSync } from './state/sync'
import { followWanted, useWanted } from './state/wanted'
import { useWidgetOpenRequests, useWidgetSync } from './state/widgets'
import { showError } from './state/toasts'
import { StatsView } from './stats/StatsView'
import { useColorScheme, useDocumentTheme, useThemeOverride } from './theme/aura'
import styles from './App.module.css'

export function App() {
  const status = useApp((s) => s.status)
  const info = useApp((s) => s.info)
  const error = useApp((s) => s.error)
  useDocumentTheme()
  useBackGesture(goBack)
  const storage = useStorageAccess()
  const appScheme = useColorScheme()
  const readerScheme = useThemeOverride((s) => s.override?.scheme)
  const immersive = useApp((s) => s.immersive)
  useSystemBars((readerScheme ?? appScheme) === 'dark', immersive)

  useEffect(() => {
    void useApp.getState().init()
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => void handleWindowShortcut(e)
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  if (status === 'loading' || storage.access === 'checking')
    return <div className={styles.splash} />
  if (status === 'error' || !info) {
    return (
      <div className={styles.fatal} role="alert">
        <h1>Readlet couldn’t start</h1>
        <p data-selectable>{error?.message}</p>
      </div>
    )
  }
  if (storage.access === 'denied') {
    return (
      <>
        <Onboarding needsAccess onAllowAccess={storage.request} />
        <Toasts />
      </>
    )
  }
  if (!info.libraryRoot) {
    return (
      <>
        <Onboarding missingFolder={info.missingLibraryRoot} />
        <Toasts />
      </>
    )
  }
  return <Shell libraryRoot={info.libraryRoot} />
}

/** The back gesture when nothing on screen takes it: back to the library, then out of the app. */
function goBack() {
  const { info, view, navigate } = useApp.getState()
  if (info?.libraryRoot && view.name !== 'library') navigate({ name: 'library' })
  else leaveApp()
}

/** The app once a library is open: keeps data in step with the core and shows the views. */
function Shell({ libraryRoot }: { libraryRoot: string }) {
  const view = useApp((s) => s.view)
  const settingsOpen = useApp((s) => s.settingsOpen)
  const notice = useApp((s) => s.notice)
  const details = useApp((s) => s.details)
  const deleting = useApp((s) => s.deleting)
  const dropping = useDropToAdd()
  const shell = useRef<HTMLDivElement>(null)
  // Android's home-screen widgets: kept up to date, and what a tap on one opens.
  useWidgetSync()
  useWidgetOpenRequests()

  useEffect(() => {
    const library = useLibrary.getState()
    void library.load().then(() => {
      void indexPendingBooks()
      // The scan started at launch may have finished before we subscribed; scan again so the
      // UI hears about it (unchanged files cost nothing).
      library.setScanning(true)
      api.rescanLibrary().catch((e) => {
        library.setScanning(false)
        showError(`Couldn’t read your books folder: ${toAppError(e).message}`)
      })
    })
    void useStats.getState().load()
    return subscribeAll([
      events.onLibraryChanged(async (report) => {
        await useLibrary.getState().scanFinished(report)
        void indexPendingBooks()
        // A book that was asked for may be here now.
        void useWanted.getState().load()
      }),
      events.onScanFailed((e) => {
        useLibrary.getState().setScanning(false)
        showError(`Couldn’t read your books folder: ${e.message}`)
      }),
      followSync(),
      followWanted(),
      events.onStoreChanged(async (changes) => {
        try {
          const library = useLibrary.getState()
          const { refreshRecords, refreshBooksById, refreshShelves, refreshElsewhere } = library
          const stats = useStats.getState()
          // Edits to a book only other devices have are applied to its card.
          const elsewhere = changes.books.some((fp) => fp in library.elsewhere)
          await Promise.all([
            changes.books.length ? refreshRecords(changes.books) : null,
            changes.books.length ? refreshBooksById(changes.books) : null,
            changes.catalog || elsewhere ? refreshElsewhere() : null,
            changes.shelves ? refreshShelves() : null,
            changes.sessions ? stats.refreshSessions() : null,
            changes.profile ? stats.refreshProfile() : null,
          ])
        } catch (e) {
          console.warn('reloading synced data failed', toAppError(e))
        }
      }),
    ])
  }, [libraryRoot])

  const reading = view.name === 'reader'
  useEffect(() => {
    if (reading) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isRefreshShortcut(e)) return
      e.preventDefault()
      if (!e.repeat) void refresh()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [reading])

  return (
    <div ref={shell} className={styles.shell}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={view.name === 'reader' ? `reader-${view.fingerprint}` : view.name}
          className={styles.view}
        >
          {view.name === 'library' && <LibraryView />}
          {view.name === 'highlights' && <HighlightsView initialBook={view.book} />}
          {view.name === 'stats' && <StatsView />}
          {view.name === 'reader' && (
            <ReaderView
              fingerprint={view.fingerprint}
              target={view.target}
              readAloud={view.readAloud}
            />
          )}
          {/* Views cross-fade through the background colour. A curtain fades rather than the view
              itself, because frosted glass inside a fading element pops when the fade ends. */}
          <motion.div
            className={styles.curtain}
            aria-hidden="true"
            initial={{ opacity: 1 }}
            animate={{ opacity: 0 }}
            exit={{ opacity: 1 }}
            transition={{ duration: 0.18 }}
          />
        </motion.div>
      </AnimatePresence>
      <OpeningCoverLayer />
      {!reading && <PullToRefresh container={shell} />}
      <AnimatePresence>
        {settingsOpen && view.name !== 'reader' && <SettingsSheet />}
        {details && view.name === 'library' && (
          <BookDetailsSheet key={details} fingerprint={details} />
        )}
      </AnimatePresence>
      {deleting && <DeleteBooksDialog {...deleting} />}
      {notice && (
        <Dialog
          title={notice.title}
          description={notice.message}
          onClose={() => useApp.getState().setNotice(null)}
          actions={
            <>
              <Button
                variant={notice.action ? 'quiet' : 'primary'}
                size="small"
                onClick={() => useApp.getState().setNotice(null)}
              >
                {notice.action ? 'Not now' : 'OK'}
              </Button>
              {notice.action && (
                <Button
                  variant="primary"
                  size="small"
                  onClick={() => {
                    useApp.getState().setNotice(null)
                    notice.action?.run()
                  }}
                >
                  {notice.action.label}
                </Button>
              )}
            </>
          }
        />
      )}
      {dropping && (
        <div className={styles.drop} aria-hidden="true">
          <div>Drop to add to your library</div>
        </div>
      )}
      <Toasts />
    </div>
  )
}

/** Files dropped anywhere on the window are copied into the library. */
function useDropToAdd(): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    // Phones have nothing to drag files from.
    if (isAndroid) return
    let unlisten: (() => void) | undefined
    let disposed = false
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const { payload } = event
        if (payload.type === 'enter' || payload.type === 'over') setOver(true)
        else if (payload.type === 'leave') setOver(false)
        else if (payload.type === 'drop') {
          setOver(false)
          void addBookFiles(payload.paths)
        }
      })
      .then((fn) => (disposed ? fn() : (unlisten = fn)))
      .catch((e) => console.warn('drag and drop unavailable', e))
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])
  return over
}
