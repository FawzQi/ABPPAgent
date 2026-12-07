import React, { useEffect, useState } from 'react'
import {
  ShieldCheck,
  ShieldAlert,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Square,
  Sparkles,
  Wrench,
  Download,
  GitBranch,
  Globe,
} from 'lucide-react'
import type { WebChatTargetId } from '@shared/types'
import { useSessionStore } from './stores/session-store'
import { useToolsStore } from './stores/tools-store'
import { SessionList } from './components/Sidebar/SessionList'
import { TargetSelector } from './components/Sidebar/TargetSelector'
import { WorkspaceTree } from './components/Sidebar/WorkspaceTree'
import { Timeline } from './components/Cockpit/Timeline'
import { Composer } from './components/Cockpit/Composer'
import { InterventionBanner } from './components/Cockpit/InterventionBanner'
import { SourceControlPanel } from './components/SourceControl/SourceControlPanel'
import { DiffViewer } from './components/Inspector/DiffViewer'
import { CustomToolsModal } from './components/Tools/CustomToolsModal'
import { WebChatDockSlot } from './components/WebChat/WebChatDockSlot'

export const App: React.FC = () => {
  const { init, activeSession, toggleAutoApprove, abortAgent, scrapeAndContinue } = useSessionStore()
  const { openModal: openToolsModal, isOpen: isToolsModalOpen } = useToolsStore()

  const [leftOpen, setLeftOpen] = useState(true)
  const [rightOpen, setRightOpen] = useState(true)
  const [rightTab, setRightTab] = useState<'source' | 'webchat'>('source')
  const [dockTargetOverride, setDockTargetOverride] = useState<WebChatTargetId | null>(null)

  const activeDockTargetId: WebChatTargetId | null =
    dockTargetOverride ?? activeSession?.targetId ?? null

  useEffect(() => {
    init()
  }, [])

  // Follow active session's target when switching sessions
  useEffect(() => {
    if (activeSession?.targetId) {
      setDockTargetOverride(null)
    }
  }, [activeSession?.id, activeSession?.targetId])

  // Auto-open right drawer on Web Chat tab when main process reveals a provider
  useEffect(() => {
    if (!window.agentApi?.onWebChatDockReveal) return
    return window.agentApi.onWebChatDockReveal((targetId) => {
      setDockTargetOverride(targetId)
      setRightOpen(true)
      setRightTab('webchat')
    })
  }, [])

  // Hide native WebContentsView whenever drawer is closed, on Source Control tab, or modal is open
  useEffect(() => {
    if (!window.agentApi?.syncWebChatDock) return
    if (!rightOpen || rightTab !== 'webchat' || isToolsModalOpen) {
      void window.agentApi.syncWebChatDock({ visible: false, targetId: activeDockTargetId })
    }
  }, [rightOpen, rightTab, isToolsModalOpen, activeDockTargetId])

  const isRunning = activeSession?.status === 'running'

  return (
    <div className="flex flex-col h-screen w-screen bg-[#16181d] text-[#e6e8eb] overflow-hidden font-sans">
      {/* Top Header Bar */}
      <header role="banner" className="h-11 border-b border-[#2c3038] bg-[#16181d] flex items-center justify-between px-3 shrink-0 select-none">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setLeftOpen(!leftOpen)}
            className="text-slate-400 hover:text-slate-200 p-1 rounded transition cursor-pointer hover:bg-[#2a2f38] focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none"
            title="Toggle Sidebar"
            aria-label={leftOpen ? 'Close sidebar' : 'Open sidebar'}
          >
            {leftOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
          </button>

          <div className="flex items-center gap-2">
            <div className="w-5 h-5 rounded bg-sky-600 flex items-center justify-center text-white">
              <Sparkles size={12} />
            </div>
            <span className="font-semibold text-xs tracking-tight text-slate-100">ABPPAgent</span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {/* Custom Tools & Pacing Modal */}
          <button
            onClick={openToolsModal}
            className="flex items-center gap-1.5 text-xs text-slate-300 hover:text-slate-100 bg-[#1e2127] hover:bg-[#2a2f38] border border-[#2c3038] px-2.5 py-1 rounded transition cursor-pointer focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none"
            title="Configure Custom Tools, Capabilities & Execution Delays"
            aria-label="Open tools and delay settings"
          >
            <Wrench size={13} className="text-sky-400" />
            <span>Tools & Delays</span>
          </button>

          {/* YOLO / Safety Mode Toggle */}
          <button
            onClick={toggleAutoApprove}
            className={`flex items-center gap-1 text-xs px-2.5 py-1 rounded font-medium transition cursor-pointer border focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:outline-none ${
              activeSession?.autoApprove
                ? 'bg-amber-950/60 text-amber-300 border-amber-800/60 hover:bg-amber-900/60'
                : 'bg-emerald-950/60 text-emerald-300 border-emerald-800/60 hover:bg-emerald-900/60'
            }`}
            title={
              activeSession?.autoApprove
                ? 'YOLO Mode: Shell commands & file edits auto-approved (safe commands)'
                : 'Safe Mode: Approvals requested for commands and modifications'
            }
            aria-label={activeSession?.autoApprove ? 'Switch to interactive safe mode' : 'Switch to auto-approve YOLO mode'}
          >
            {activeSession?.autoApprove ? <ShieldAlert size={13} /> : <ShieldCheck size={13} />}
            <span>{activeSession?.autoApprove ? 'YOLO (Auto-run)' : 'Interactive'}</span>
          </button>

          <button
            onClick={scrapeAndContinue}
            title="Scrape the latest response from the web chat window and resume the agent loop"
            className="flex items-center gap-1 text-xs bg-[#1e222a] hover:bg-[#262b33] border border-[#2c3038] text-slate-200 px-2.5 py-1 rounded font-medium transition cursor-pointer focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none"
            aria-label="Scrape latest response and continue the agent loop"
          >
            <Download size={12} />
            <span>Scrape &amp; Continue</span>
          </button>

          {isRunning && (
            <button
              onClick={abortAgent}
              className="flex items-center gap-1 text-xs bg-rose-600 hover:bg-rose-500 text-white px-2.5 py-1 rounded font-medium transition cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none"
              aria-label="Abort agent execution"
            >
              <Square size={12} fill="currentColor" />
              <span>Abort</span>
            </button>
          )}

          <div className="h-4 w-px bg-[#2c3038]" />

          <button
            onClick={() => setRightOpen(!rightOpen)}
            className="text-slate-400 hover:text-slate-200 p-1 rounded transition cursor-pointer hover:bg-[#2a2f38] focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none"
            title="Toggle Source Control & Diffs Drawer"
            aria-label={rightOpen ? 'Close source control drawer' : 'Open source control drawer'}
          >
            {rightOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          </button>
        </div>
      </header>

      {/* Main 3-Column Cockpit Layout */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Column: Sidebar */}
        {leftOpen && (
          <aside role="complementary" aria-label="Session and workspace navigation" className="w-64 border-r border-[#2c3038] bg-[#16181d] flex flex-col shrink-0 select-none">
            <SessionList />
            <TargetSelector />
            <WorkspaceTree />
          </aside>
        )}

        {/* Center Column: Agent Cockpit */}
        <main role="main" aria-label="Agent execution timeline" className="flex-1 flex flex-col min-w-0 bg-[#16181d]">
          <InterventionBanner />
          <Timeline />
          <Composer />
        </main>

        {/* Right Column: Source Control & Docked Web Chat Drawer */}
        {rightOpen && (
          <aside
            role="complementary"
            aria-label="Source control and docked web chat"
            className={`${
              rightTab === 'webchat' ? 'w-[480px] xl:w-[560px]' : 'w-84'
            } border-l border-[#2c3038] bg-[#16181d] flex flex-col shrink-0 select-none min-h-0 transition-[width] duration-150`}
          >
            {/* Right Drawer Tab Switcher */}
            <div className="flex items-center gap-1 p-1.5 border-b border-[#2c3038] bg-[#14161b] shrink-0">
              <button
                type="button"
                onClick={() => setRightTab('source')}
                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded text-xs font-medium transition cursor-pointer ${
                  rightTab === 'source'
                    ? 'bg-[#22262f] text-slate-100 border border-[#323846]'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-[#1c1f26] border border-transparent'
                }`}
              >
                <GitBranch size={12} />
                <span>Source Control</span>
              </button>
              <button
                type="button"
                onClick={() => setRightTab('webchat')}
                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded text-xs font-medium transition cursor-pointer ${
                  rightTab === 'webchat'
                    ? 'bg-sky-600/20 text-sky-300 border border-sky-500/40'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-[#1c1f26] border border-transparent'
                }`}
              >
                <Globe size={12} />
                <span className="truncate">
                  Web Chat{activeDockTargetId ? ` (${activeDockTargetId})` : ''}
                </span>
              </button>
            </div>

            {rightTab === 'source' ? (
              <>
                <div className="h-[48%] min-h-48 flex flex-col min-h-0 overflow-hidden">
                  <SourceControlPanel />
                </div>
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  <DiffViewer />
                </div>
              </>
            ) : (
              <WebChatDockSlot
                visible={rightOpen && rightTab === 'webchat' && !isToolsModalOpen}
                targetId={activeDockTargetId}
              />
            )}
          </aside>
        )}
      </div>

      {/* Custom Tools Modal */}
      <CustomToolsModal />
    </div>
  )
}
