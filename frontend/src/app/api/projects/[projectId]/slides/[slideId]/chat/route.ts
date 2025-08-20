/**
 * Slide Chat API Route
 * 
 * POST /api/projects/[projectId]/slides/[slideId]/chat
 * Request: { userText: string, slideNumber?: number, sessionContext?: object }
 * Response: { target_slide: number, suggested_edits: SlideEdit[], why: string, risks: string[], requires_regen: boolean }
 * 
 * GET /api/projects/[projectId]/slides/[slideId]/chat  
 * Response: Chat context/history for this slide
 */

import { NextRequest, NextResponse } from 'next/server'
import { createRouteHandlerClient } from '@supabase/auth-helpers-nextjs'
import { cookies } from 'next/headers'
import { z } from 'zod'

// Zod validation schemas
const ChatRequestSchema = z.object({
  userText: z.string().min(1, 'userText is required'),
  slideNumber: z.number().optional(),
  sessionContext: z.record(z.any()).optional()
})

interface ChatRequest {
  userText: string
  slideNumber?: number  // Optional - may be inferred from URL
  sessionContext?: Record<string, any>  // Optional chat history context
}

interface ChatResponse {
  target_slide: number | null
  suggested_edits: Array<{
    slide: number
    action: 'retitle' | 'replace_bullets' | 'insert_image' | 'remove_image' | 'insert_after' | 'delete'
    payload: Record<string, any>
  }>
  why: string
  risks: string[]
  requires_regen: boolean
  session_id?: string  // For tracking chat context
}

const BACKEND_URL = process.env.NEXT_PUBLIC_API_URL || process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:8000'

export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ projectId: string; slideId: string }> }
) {
  let projectId: string = ''
  let slideId: string = ''
  
  try {
    const params = await ctx.params
    projectId = params.projectId
    slideId = params.slideId
    
    // Parse and validate request body
    const body = await request.json().catch(() => null)
    if (!body) {
      return NextResponse.json(
        { error: 'Invalid JSON body', details: 'Request body must be valid JSON' },
        { status: 400 }
      )
    }
    
    // Validate with Zod
    const validation = ChatRequestSchema.safeParse(body)
    if (!validation.success) {
      return NextResponse.json(
        { 
          error: 'Invalid request body', 
          details: validation.error.flatten().fieldErrors 
        },
        { status: 400 }
      )
    }
    
    const validatedBody = validation.data
    
    // Additional parameter validation
    if (!projectId || !slideId) {
      return NextResponse.json(
        { error: 'Missing URL parameters', details: { projectId, slideId } },
        { status: 400 }
      )
    }

    // Get user authentication
    const cookieStore = cookies()
    const supabase = createRouteHandlerClient({ cookies: () => cookieStore })
    const { data: { session }, error: authError } = await supabase.auth.getSession()
    
    // Also accept Authorization header fallback
    const authHeader = request.headers.get('authorization') || request.headers.get('Authorization')
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined
    const accessToken = bearer ?? session?.access_token
    
    if (!accessToken) {
      return NextResponse.json(
        { error: 'Authentication required', details: 'No session or bearer token' },
        { status: 401 }
      )
    }

    // Verify project access
    const { data: project, error: projectError } = await supabase
      .from('projects')
      .select('id, user_id')
      .eq('id', projectId)
      .single()

    if (projectError || !project) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 404 }
      )
    }

    if (session && project.user_id !== session.user.id) {
      return NextResponse.json(
        { error: 'Access denied' },
        { status: 403 }
      )
    }

    // Prepare request for backend SlideReviewChatAgent
    const slideNumber = validatedBody.slideNumber || parseInt(slideId, 10)
    const backendRequest = {
      user_text: validatedBody.userText,
      slide_number: slideNumber,
      deck_id: projectId,
      session_context: validatedBody.sessionContext || {}
    }

    console.log(`[ChatAPI] Slide chat request:`, {
      projectId,
      slideId,  // This is the slide UUID from URL
      slideNumber,
      userTextLength: validatedBody.userText.length,
      hasSessionContext: !!validatedBody.sessionContext,
      hasAuth: !!accessToken,
      authPrefix: accessToken?.substring(0, 8) + '...'
    })

    // Call backend SlideReviewChatAgent.review_message()
    const backendUrl = `${BACKEND_URL}/projects/${projectId}/slides/chat`
    
    console.debug(`[ChatAPI] Upstream request:`, {
      url: backendUrl,
      method: 'POST',
      slideUuid: slideId,
      slideNumber,
      hasAuthHeader: !!accessToken
    })
    
    const response = await fetch(backendUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${accessToken}`
      },
      body: JSON.stringify(backendRequest)
    })

    if (!response.ok) {
      const errorText = await response.text()
      console.error(`[ChatAPI] Backend error:`, {
        upstreamUrl: backendUrl,
        status: response.status,
        statusText: response.statusText,
        body: errorText,
        requestBody: backendRequest
      })
      
      // Try to parse and proxy upstream error
      let errorData = { error: 'Unknown backend error' }
      try {
        errorData = JSON.parse(errorText)
      } catch (e) {
        errorData = { error: `Backend error: ${response.statusText}`, message: errorText }
      }
      
      // Proxy upstream status and error directly
      return NextResponse.json(errorData, { status: response.status })
    }

    const chatResult = await response.json()
    
    // Transform backend response to frontend format
    const apiResponse: ChatResponse = {
      target_slide: chatResult.target_slide,
      suggested_edits: chatResult.suggested_edits || [],
      why: chatResult.why || '',
      risks: chatResult.risks || [],
      requires_regen: chatResult.requires_regen || false,
      session_id: chatResult.session_id
    }

    console.log(`[ChatAPI] Chat analysis complete:`, {
      projectId,
      slideNumber,
      editsCount: apiResponse.suggested_edits.length,
      risksCount: apiResponse.risks.length,
      requiresRegen: apiResponse.requires_regen
    })

    return NextResponse.json(apiResponse)

  } catch (error) {
    console.error('[ChatAPI] Error in slide chat endpoint:', {
      projectId,
      slideId,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined
    })
    
    return Response.json(
      { 
        error: 'Slide chat failed',
        message: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    )
  }
}

// GET method for retrieving chat history/context
export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ projectId: string; slideId: string }> }
) {
  try {
    const { projectId, slideId } = await ctx.params
    
    // Get user authentication
    const cookieStore = cookies()
    const supabase = createRouteHandlerClient({ cookies: () => cookieStore })
    const { data: { session }, error: authError } = await supabase.auth.getSession()
    
    if (authError || !session) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      )
    }

    // Get chat context for this slide/project combination
    const backendUrl = `${BACKEND_URL}/projects/${projectId}/slides/${slideId}/chat/context`
    const response = await fetch(backendUrl, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${session.access_token}`
      }
    })

    if (!response.ok) {
      return NextResponse.json(
        { error: 'Failed to retrieve chat context' },
        { status: response.status }
      )
    }

    const contextData = await response.json()
    return NextResponse.json(contextData)

  } catch (error) {
    console.error('Error retrieving chat context:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
