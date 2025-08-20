'use client'

import { useState, useRef, useEffect } from 'react'
import { Send, Loader2, Bot, User, AlertTriangle, Eye, Check, X, ChevronDown, ChevronUp } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { useSupabaseAuth } from '@/hooks/useSupabaseAuthSimple'

type SlideItem = { id: string; number: number; title?: string }

interface SlideEdit {
  slide: number
  action: 'retitle' | 'replace_bullets' | 'insert_image' | 'remove_image' | 'insert_after' | 'delete'
  payload: Record<string, any>
}

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: string
  suggested_edits?: SlideEdit[]
  risks?: string[]
  requires_regen?: boolean
}

interface RegenerationPreview {
  preview_artifact_path: string | null
  changed_slide_numbers: number[]
  coherence_warnings: string[]
  preview_results?: Array<{
    slide_number: number
    render_result: any
    coherence_warnings: string[]
  }>
  generation_metadata?: Record<string, any>
}

interface SlideReviewChatProps {
  projectId: string          // Project UUID
  currentSlideId: string     // Current slide UUID
  currentSlideNumber: number // Human-friendly slide number (1..N)
  totalSlides: number
  slides?: SlideItem[]       // Available slides for dropdown
  selectedSlide?: SlideItem  // Currently selected slide
  onSlideRegenerated?: (slideNumbers: number[]) => void
  className?: string
}

export function SlideReviewChat({ 
  projectId, 
  currentSlideId, 
  currentSlideNumber,
  totalSlides,
  slides,
  selectedSlide,
  onSlideRegenerated,
  className 
}: SlideReviewChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isCollapsed, setIsCollapsed] = useState(true)
  // Controlled state with safe initialization
  const [slideNumber, setSlideNumber] = useState<number>(() => 
    currentSlideNumber ?? selectedSlide?.number ?? 1
  )
  const [slideUuid, setSlideUuid] = useState<string | null>(() => 
    selectedSlide?.id ?? currentSlideId ?? slides?.[0]?.id ?? null
  )
  const [pendingEdits, setPendingEdits] = useState<SlideEdit[]>([])
  const [previewData, setPreviewData] = useState<RegenerationPreview | null>(null)
  const [isApplying, setIsApplying] = useState(false)
  const [showDetailedWarnings, setShowDetailedWarnings] = useState(false)
  const [sessionId, setSessionId] = useState<string>()
  
  // Slides array with fallback
  const slidesArray: SlideItem[] = slides ?? Array.from({ length: totalSlides }, (_, i) => ({
    id: `slide-${i + 1}`, // Fallback UUID
    number: i + 1,
    title: `Slide ${i + 1}`
  }))
  
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const { supabase } = useSupabaseAuth()

  // Auto-scroll to bottom when new messages arrive
  useEffect(() => {
    if (scrollAreaRef.current) {
      scrollAreaRef.current.scrollTop = scrollAreaRef.current.scrollHeight
    }
  }, [messages])

  // Update slide state when props change
  useEffect(() => {
    if (selectedSlide) {
      setSlideNumber(selectedSlide.number)
      setSlideUuid(selectedSlide.id)
    } else if (currentSlideId && currentSlideNumber) {
      setSlideNumber(currentSlideNumber)
      setSlideUuid(currentSlideId)
    }
  }, [selectedSlide, currentSlideId, currentSlideNumber])

  // Slide selection handler
  const handleSelectSlide = (value: string) => {
    const n = Number(value)
    setSlideNumber(n)
    const match = slidesArray.find(s => s.number === n)
    setSlideUuid(match?.id ?? null)
    
    console.debug('[SlideReviewChat] Slide selection changed:', { 
      slideNumber: n, 
      slideUuid: match?.id ?? null,
      selectedSlide: match 
    })
  }

  const sendMessage = async () => {
    if (!input.trim() || isLoading) return

    // Validate required parameters
    if (!projectId || !slideUuid || !slideNumber) {
      console.error('[SlideReviewChat] Missing identifiers:', { projectId, slideUuid, slideNumber })
      toast.error('Please select a slide first')
      return
    }

    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: input.trim(),
      timestamp: new Date().toISOString()
    }

    setMessages(prev => [...prev, userMessage])
    setInput('')
    setIsLoading(true)
    setPendingEdits([])
    setPreviewData(null)

    // Build URL explicitly with validation (slideUuid in path, slideNumber in body)
    const chatUrl = `/api/projects/${projectId}/slides/${slideUuid}/chat`
    if (!chatUrl.includes('/api/projects/') || chatUrl.includes('undefined')) {
      console.error('[SlideReviewChat] Invalid chat URL construction:', { chatUrl, projectId, slideUuid })
      toast.error('Invalid project or slide parameters')
      return
    }
    
    const requestPayload = {
      userText: userMessage.content,
      slideNumber: slideNumber,  // Number in body, UUID in URL
      sessionContext: { session_id: sessionId }
    }
    
    // Debug logging (no PII)
    console.debug('[SlideReviewChat] Chat request details:', { 
      projectId, 
      slideUuid,
      slideNumber,
      path: chatUrl,
      userTextLength: userMessage.content.length,
      hasSessionId: !!sessionId
    })

    try {
      // Get the current session for auth token
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) {
        throw new Error('No authentication session')
      }
      
      // Log auth token presence
      console.debug('[SlideReviewChat] Auth details:', {
        hasAuth: !!session?.access_token,
        authPrefix: session?.access_token?.substring(0, 8) + '...'
      })
      
      const response = await fetch(chatUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token && { 'Authorization': `Bearer ${session.access_token}` })
        },
        body: JSON.stringify(requestPayload)
      })

      if (!response.ok) {
        const errorText = await response.text()
        console.error('[SlideReviewChat] Chat API error:', {
          url: chatUrl,
          status: response.status,
          statusText: response.statusText,
          body: errorText
        })
        
        // Try to parse error message from response
        let errorMessage = `Failed to send message (${response.status})`
        try {
          const errorData = JSON.parse(errorText)
          errorMessage = errorData.error || errorMessage
        } catch (e) {
          // Use default message if response isn't JSON
        }
        
        throw new Error(errorMessage)
      }

      const data = await response.json()

      const assistantMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: data.why || 'I\'ve analyzed your request.',
        timestamp: new Date().toISOString(),
        suggested_edits: data.suggested_edits || [],
        risks: data.risks || [],
        requires_regen: data.requires_regen || false
      }

      setMessages(prev => [...prev, assistantMessage])
      setPendingEdits(data.suggested_edits || [])
      
      // Store session ID for context
      if (data.session_id) {
        setSessionId(data.session_id)
      }

    } catch (error) {
      console.error('Error sending message:', error)
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred'
      toast.error(`Chat error: ${errorMessage}`)
      
      // Add error message
      setMessages(prev => [...prev, {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: `Sorry, I encountered an error: ${errorMessage}. Please try again.`,
        timestamp: new Date().toISOString()
      }])
    } finally {
      setIsLoading(false)
    }
  }

  const previewChanges = async () => {
    if (pendingEdits.length === 0) return

    // Validate required parameters
    if (!projectId || !slideUuid || !slideNumber) {
      console.error('[SlideReviewChat] Missing identifiers:', { projectId, slideUuid, slideNumber })
      toast.error('Please select a slide first')
      return
    }

    setIsLoading(true)
    
    // Build URL explicitly with validation
    const regenerateUrl = `/api/projects/${projectId}/slides/${slideUuid}/regenerate`
    if (!regenerateUrl.includes('/api/projects/') || regenerateUrl.includes('undefined')) {
      console.error('[SlideReviewChat] Invalid regenerate URL construction:', { regenerateUrl, projectId, slideUuid })
      toast.error('Invalid project or slide parameters')
      return
    }
    
    const requestPayload = {
      edits: pendingEdits,
      dryRun: true,
      sessionId: sessionId
    }
    
    // Debug logging (no PII)
    console.debug('[SlideReviewChat] Preview request details:', { 
      projectId, 
      slideUuid,
      slideNumber,
      path: regenerateUrl,
      editsCount: pendingEdits.length,
      dryRun: true,
      hasSessionId: !!sessionId
    })
    
    try {
      // Get the current session for auth token
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) {
        throw new Error('No authentication session')
      }

      const response = await fetch(regenerateUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token && { 'Authorization': `Bearer ${session.access_token}` })
        },
        body: JSON.stringify(requestPayload)
      })

      if (!response.ok) {
        const errorText = await response.text()
        console.error('[SlideReviewChat] Preview API error:', {
          url: regenerateUrl,
          status: response.status,
          statusText: response.statusText,
          body: errorText
        })
        
        // Try to parse error message from response
        let errorMessage = `Failed to preview changes (${response.status})`
        try {
          const errorData = JSON.parse(errorText)
          errorMessage = errorData.error || errorMessage
        } catch (e) {
          // Use default message if response isn't JSON
        }
        
        throw new Error(errorMessage)
      }

      const previewResult = await response.json()
      setPreviewData(previewResult)

    } catch (error) {
      console.error('Error previewing changes:', error)
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred'
      toast.error(`Preview error: ${errorMessage}`)
      
      // Add error feedback
      setMessages(prev => [...prev, {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: `Failed to generate preview: ${errorMessage}. Please try again.`,
        timestamp: new Date().toISOString()
      }])
    } finally {
      setIsLoading(false)
    }
  }

  const applyChanges = async () => {
    if (pendingEdits.length === 0) return

    // Validate required parameters
    if (!projectId || !slideUuid || !slideNumber) {
      console.error('[SlideReviewChat] Missing identifiers:', { projectId, slideUuid, slideNumber })
      toast.error('Please select a slide first')
      return
    }

    setIsApplying(true)
    
    // Build URL explicitly with validation
    const regenerateUrl = `/api/projects/${projectId}/slides/${slideUuid}/regenerate`
    if (!regenerateUrl.includes('/api/projects/') || regenerateUrl.includes('undefined')) {
      console.error('[SlideReviewChat] Invalid regenerate URL construction:', { regenerateUrl, projectId, slideUuid })
      toast.error('Invalid project or slide parameters')
      return
    }
    
    const requestPayload = {
      edits: pendingEdits,
      dryRun: false,
      sessionId: sessionId
    }
    
    // Debug logging (no PII)
    console.debug('[SlideReviewChat] Apply request details:', { 
      projectId, 
      slideUuid,
      slideNumber,
      path: regenerateUrl,
      editsCount: pendingEdits.length,
      dryRun: false,
      hasSessionId: !!sessionId
    })
    
    try {
      // Get the current session for auth token
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) {
        throw new Error('No authentication session')
      }

      const response = await fetch(regenerateUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token && { 'Authorization': `Bearer ${session.access_token}` })
        },
        body: JSON.stringify(requestPayload)
      })

      if (!response.ok) {
        const errorText = await response.text()
        console.error('[SlideReviewChat] Apply API error:', {
          url: regenerateUrl,
          status: response.status,
          statusText: response.statusText,
          body: errorText
        })
        
        // Try to parse error message from response
        let errorMessage = `Failed to apply changes (${response.status})`
        try {
          const errorData = JSON.parse(errorText)
          errorMessage = errorData.error || errorMessage
        } catch (e) {
          // Use default message if response isn't JSON
        }
        
        throw new Error(errorMessage)
      }

      const result = await response.json()
      
      // Clear pending state
      setPendingEdits([])
      setPreviewData(null)
      
      toast.success(`Successfully updated ${result.changed_slide_numbers?.length || 0} slide(s)`)
      
      // Add success message
      setMessages(prev => [...prev, {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: `✅ Successfully updated ${result.changed_slide_numbers?.length || 0} slide(s). ${result.coherence_warnings?.length > 0 ? `Note: ${result.coherence_warnings.length} coherence warning(s).` : ''}`,
        timestamp: new Date().toISOString()
      }])

      // Notify parent component about regenerated slides
      if (onSlideRegenerated && result.changed_slide_numbers) {
        onSlideRegenerated(result.changed_slide_numbers)
      }

    } catch (error) {
      console.error('Error applying changes:', error)
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred'
      toast.error(`Apply error: ${errorMessage}`)
      
      setMessages(prev => [...prev, {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: `Failed to apply changes: ${errorMessage}. Please try again.`,
        timestamp: new Date().toISOString()
      }])
    } finally {
      setIsApplying(false)
    }
  }

  const categorizeWarnings = (warnings: string[]) => {
    const critical = warnings.filter(w => w.includes('CRITICAL'))
    const high = warnings.filter(w => w.includes('LOW coherence'))
    const moderate = warnings.filter(w => w.includes('MODERATE'))
    const info = warnings.filter(w => !critical.includes(w) && !high.includes(w) && !moderate.includes(w))
    
    return { critical, high, moderate, info }
  }

  const getWarningColor = (warning: string) => {
    if (warning.includes('CRITICAL')) return 'destructive'
    if (warning.includes('LOW coherence')) return 'destructive'
    if (warning.includes('MODERATE')) return 'default'
    return 'secondary'
  }

  const handleKeyPress = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    }
  }

  const cancelPreview = () => {
    setPendingEdits([])
    setPreviewData(null)
  }

  return (
    <Card className={cn("flex flex-col", className)}>
      <CardHeader className="p-3 cursor-pointer" onClick={() => setIsCollapsed(!isCollapsed)}>
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm font-medium">Slide Review Chat</CardTitle>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="text-xs">
              <Bot className="w-3 h-3 mr-1" />
              AI
            </Badge>
            {isCollapsed ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
          </div>
        </div>
      </CardHeader>

      {!isCollapsed && (
        <CardContent className="p-0 flex flex-col h-96">
          {/* Target Slide Selector */}
          <div className="p-3 border-b bg-muted/50">
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Target slide:</span>
              <Select value={String(slideNumber)} onValueChange={handleSelectSlide}>
                <SelectTrigger className="w-20 h-7">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {slidesArray.map(s => (
                    <SelectItem key={s.id} value={String(s.number)}>
                      Slide {s.number}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="text-muted-foreground">of {totalSlides}</span>
            </div>
          </div>

          {/* Chat Messages */}
          <ScrollArea className="flex-1 p-3" ref={scrollAreaRef}>
            <div className="space-y-3">
              {messages.length === 0 && (
                <div className="text-center py-6 text-muted-foreground">
                  <Bot className="w-8 h-8 mx-auto mb-2 text-muted-foreground/50" />
                  <p className="text-xs">
                    Describe how you'd like to improve the selected slide.
                  </p>
                </div>
              )}

              {messages.map((message) => (
                <div key={message.id} className="space-y-2">
                  <div
                    className={cn(
                      "flex gap-2",
                      message.role === 'user' ? 'justify-end' : 'justify-start'
                    )}
                  >
                    {message.role === 'assistant' && (
                      <div className="w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0 mt-0.5">
                        <Bot className="w-3 h-3 text-primary" />
                      </div>
                    )}
                    
                    <div
                      className={cn(
                        "max-w-[85%] rounded-lg px-3 py-2 text-xs",
                        message.role === 'user'
                          ? 'bg-ekona-red text-white'
                          : 'bg-muted'
                      )}
                    >
                      <div className="prose prose-xs max-w-none dark:prose-invert">
                        <ReactMarkdown 
                          remarkPlugins={[remarkGfm]}
                          components={{
                            p: ({ children }) => <p className="mb-1 last:mb-0">{children}</p>,
                            ul: ({ children }) => <ul className="ml-3 mb-1 list-disc">{children}</ul>,
                            li: ({ children }) => <li className="text-xs">{children}</li>,
                            code: ({ children }) => <code className="bg-muted px-1 py-0.5 rounded text-xs">{children}</code>,
                            pre: ({ children }) => <pre className="bg-muted p-2 rounded text-xs overflow-x-auto">{children}</pre>,
                            a: ({ href, children }) => <a href={href} className="text-blue-600 hover:text-blue-800 underline" target="_blank" rel="noopener noreferrer">{children}</a>
                          }}
                        >
                          {message.content}
                        </ReactMarkdown>
                      </div>
                    </div>

                    {message.role === 'user' && (
                      <div className="w-6 h-6 rounded-full bg-ekona-red flex items-center justify-center flex-shrink-0 mt-0.5">
                        <User className="w-3 h-3 text-white" />
                      </div>
                    )}
                  </div>

                  {/* Show risks if present */}
                  {message.risks && message.risks.length > 0 && (
                    <Alert className="ml-8">
                      <AlertTriangle className="w-4 h-4" />
                      <AlertDescription className="text-xs">
                        <strong>Potential risks:</strong>
                        <ul className="mt-1 list-disc list-inside">
                          {message.risks.map((risk, idx) => (
                            <li key={idx}>{risk}</li>
                          ))}
                        </ul>
                      </AlertDescription>
                    </Alert>
                  )}
                </div>
              ))}

              {isLoading && (
                <div className="flex gap-2">
                  <div className="w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center">
                    <Bot className="w-3 h-3 text-primary" />
                  </div>
                  <div className="bg-muted rounded-lg px-3 py-2">
                    <div className="flex items-center gap-2">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span className="text-xs">Analyzing...</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </ScrollArea>

          {/* Enhanced Preview Section */}
          {previewData && (
            <div className="p-3 border-t bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/20 dark:to-indigo-950/20">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Eye className="w-4 h-4 text-blue-600" />
                  <span className="text-sm font-medium text-blue-600">
                    Preview Results ({previewData.changed_slide_numbers.length} slide{previewData.changed_slide_numbers.length !== 1 ? 's' : ''})
                  </span>
                  {previewData.coherence_warnings.length > 0 && (
                    <Badge variant="destructive" className="text-xs">
                      {previewData.coherence_warnings.length} warning{previewData.coherence_warnings.length !== 1 ? 's' : ''}
                    </Badge>
                  )}
                </div>
                
                {/* Enhanced Coherence Warnings Display */}
                {previewData.coherence_warnings.length > 0 && (
                  <div className="space-y-2">
                    {(() => {
                      const { critical, high, moderate, info } = categorizeWarnings(previewData.coherence_warnings)
                      
                      return (
                        <>
                          {/* Critical Warnings */}
                          {critical.length > 0 && (
                            <Alert variant="destructive">
                              <AlertTriangle className="w-4 h-4" />
                              <AlertDescription className="text-xs">
                                <strong className="text-red-700 dark:text-red-300">Critical Issues:</strong>
                                <ul className="mt-1 list-disc list-inside space-y-1">
                                  {critical.map((warning, idx) => (
                                    <li key={idx} className="text-red-600 dark:text-red-400">{warning}</li>
                                  ))}
                                </ul>
                              </AlertDescription>
                            </Alert>
                          )}
                          
                          {/* High Priority Warnings */}
                          {high.length > 0 && (
                            <Alert variant="destructive">
                              <AlertTriangle className="w-4 h-4" />
                              <AlertDescription className="text-xs">
                                <strong className="text-orange-700 dark:text-orange-300">High Priority:</strong>
                                <ul className="mt-1 list-disc list-inside space-y-1">
                                  {high.map((warning, idx) => (
                                    <li key={idx} className="text-orange-600 dark:text-orange-400">{warning}</li>
                                  ))}
                                </ul>
                              </AlertDescription>
                            </Alert>
                          )}
                          
                          {/* Moderate Warnings */}
                          {moderate.length > 0 && (
                            <Alert>
                              <AlertTriangle className="w-4 h-4" />
                              <AlertDescription className="text-xs">
                                <strong className="text-yellow-700 dark:text-yellow-300">Moderate Concerns:</strong>
                                <ul className="mt-1 list-disc list-inside space-y-1">
                                  {moderate.map((warning, idx) => (
                                    <li key={idx} className="text-yellow-600 dark:text-yellow-400">{warning}</li>
                                  ))}
                                </ul>
                              </AlertDescription>
                            </Alert>
                          )}
                          
                          {/* Info/Other Warnings - Collapsible */}
                          {info.length > 0 && (
                            <div>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-xs p-1 h-auto"
                                onClick={() => setShowDetailedWarnings(!showDetailedWarnings)}
                              >
                                {showDetailedWarnings ? 'Hide' : 'Show'} Additional Details ({info.length})
                                {showDetailedWarnings ? <ChevronUp className="w-3 h-3 ml-1" /> : <ChevronDown className="w-3 h-3 ml-1" />}
                              </Button>
                              
                              {showDetailedWarnings && (
                                <Alert className="mt-1">
                                  <AlertDescription className="text-xs">
                                    <ul className="list-disc list-inside space-y-1">
                                      {info.map((warning, idx) => (
                                        <li key={idx} className="text-muted-foreground">{warning}</li>
                                      ))}
                                    </ul>
                                  </AlertDescription>
                                </Alert>
                              )}
                            </div>
                          )}
                        </>
                      )
                    })()}
                  </div>
                )}
                
                {/* Preview Summary */}
                <div className="text-xs text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-900/30 p-2 rounded">
                  <strong>Preview Summary:</strong> Changes ready for slides {previewData.changed_slide_numbers.join(', ')}.
                  {previewData.preview_artifact_path && (
                    <span className="block mt-1">Preview artifacts generated for comparison.</span>
                  )}
                </div>

                <div className="flex gap-2">
                  <Button 
                    size="sm" 
                    onClick={applyChanges}
                    disabled={isApplying}
                    className="flex-1"
                    variant={previewData.coherence_warnings.some(w => w.includes('CRITICAL')) ? 'destructive' : 'default'}
                  >
                    {isApplying ? (
                      <>
                        <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                        Applying...
                      </>
                    ) : (
                      <>
                        <Check className="w-3 h-3 mr-1" />
                        {previewData.coherence_warnings.some(w => w.includes('CRITICAL')) 
                          ? 'Apply Despite Warnings' 
                          : 'Apply Changes'
                        }
                      </>
                    )}
                  </Button>
                  <Button 
                    size="sm" 
                    variant="outline"
                    onClick={cancelPreview}
                    disabled={isApplying}
                  >
                    <X className="w-3 h-3 mr-1" />
                    Revise Request
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          {pendingEdits.length > 0 && !previewData && (
            <div className="p-3 border-t bg-yellow-50 dark:bg-yellow-950/20">
              <div className="space-y-2">
                <div className="text-xs text-yellow-700 dark:text-yellow-300">
                  {pendingEdits.length} edit(s) suggested for slide {slideNumber}
                </div>
                <Button 
                  size="sm" 
                  variant="outline"
                  onClick={previewChanges}
                  disabled={isLoading}
                  className="w-full"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                      Generating Preview...
                    </>
                  ) : (
                    <>
                      <Eye className="w-3 h-3 mr-1" />
                      Preview Changes
                    </>
                  )}
                </Button>
              </div>
            </div>
          )}

          {/* Input Section */}
          <div className="p-3 border-t">
            <div className="flex gap-2">
              <Textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyPress={handleKeyPress}
                placeholder={`Describe changes for slide ${slideNumber}...`}
                className="min-h-[60px] resize-none text-xs"
                disabled={isLoading || isApplying}
              />
              <Button
                onClick={sendMessage}
                disabled={!input.trim() || isLoading || isApplying}
                size="icon"
                className="h-[60px] w-[50px]"
              >
                {isLoading ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Send className="w-3 h-3" />
                )}
              </Button>
            </div>
          </div>
        </CardContent>
      )}
    </Card>
  )
}
