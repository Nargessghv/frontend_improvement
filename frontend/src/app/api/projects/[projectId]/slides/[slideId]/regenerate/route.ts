/**
 * Slide Regeneration API Route
 * 
 * POST /api/projects/[projectId]/slides/[slideId]/regenerate
 * Request: { edits: SlideEdit[], dryRun?: boolean, sessionId?: string }
 * Response: { preview_artifact_path: string | null, applied: boolean, changed_slide_numbers: number[], coherence_warnings: string[] }
 * 
 * GET /api/projects/[projectId]/slides/[slideId]/regenerate
 * Response: Regeneration history for this slide
 */

import { NextRequest, NextResponse } from 'next/server'
import { createRouteHandlerClient } from '@supabase/auth-helpers-nextjs'
import { cookies } from 'next/headers'
import { z } from 'zod'

// Zod validation schemas
const SlideEditSchema = z.object({
  slide: z.number().int().positive(),
  action: z.enum(['retitle', 'replace_bullets', 'insert_image', 'remove_image', 'insert_after', 'delete']),
  payload: z.record(z.any())
})

const RegenerateRequestSchema = z.object({
  edits: z.array(SlideEditSchema).min(1, 'At least one edit is required'),
  dryRun: z.boolean().optional(),
  sessionId: z.string().optional()
})

interface SlideEdit {
  slide: number
  action: 'retitle' | 'replace_bullets' | 'insert_image' | 'remove_image' | 'insert_after' | 'delete'
  payload: Record<string, any>
}

interface RegenerateRequest {
  edits: SlideEdit[]
  dryRun?: boolean
  sessionId?: string  // For tracking review context
}

interface RegenerationResult {
  preview_artifact_path: string | null
  applied: boolean
  changed_slide_numbers: number[]
  coherence_warnings: string[]
  generation_metadata?: Record<string, any>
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
    const validation = RegenerateRequestSchema.safeParse(body)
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

    // Verify project access and ownership
    const { data: project, error: projectError } = await supabase
      .from('projects')
      .select('id, user_id, status')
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

    // Check if project is in a state that allows regeneration
    if (project.status !== 'completed' && project.status !== 'review') {
      return NextResponse.json(
        { error: 'Project must be completed before slide regeneration' },
        { status: 409 }
      )
    }

    // Prepare request for backend SlideReviewChatAgent
    const dryRun = validatedBody.dryRun || false
    const backendRequest = {
      deck_id: projectId,
      edits: validatedBody.edits,
      dry_run: dryRun,
      session_id: validatedBody.sessionId
    }

    console.log(`[RegenerateAPI] Slide regeneration request:`, {
      projectId,
      slideId,  // This is the slide UUID from URL
      editsCount: validatedBody.edits.length,
      dryRun,
      hasSessionId: !!validatedBody.sessionId,
      projectStatus: project.status,
      hasAuth: !!accessToken,
      authPrefix: accessToken?.substring(0, 8) + '...'
    })

    // Call backend SlideReviewChatAgent.apply_edits()
    const backendUrl = `${BACKEND_URL}/projects/${projectId}/slides/regenerate`
    
    console.debug(`[RegenerateAPI] Upstream request:`, {
      url: backendUrl,
      method: 'POST',
      slideUuid: slideId,
      editsCount: validatedBody.edits.length,
      dryRun,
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
      console.error(`[RegenerateAPI] Backend error:`, {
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

    const regenerationResult = await response.json()
    
    // Transform backend response to frontend format
    const apiResponse: RegenerationResult = {
      preview_artifact_path: regenerationResult.preview_artifact_path,
      applied: regenerationResult.applied,
      changed_slide_numbers: regenerationResult.changed_slide_numbers || [],
      coherence_warnings: regenerationResult.coherence_warnings || [],
      generation_metadata: regenerationResult.generation_metadata
    }

    // If not dry run and changes were applied, update project status
    if (!dryRun && apiResponse.applied) {
      await supabase
        .from('projects')
        .update({ 
          status: 'review',
          updated_at: new Date().toISOString()
        })
        .eq('id', projectId)
      
      console.log(`Project ${projectId} status updated to 'review' after slide regeneration`)
    }

    console.log(`[RegenerateAPI] Regeneration complete:`, {
      projectId,
      dryRun,
      applied: apiResponse.applied,
      changedSlidesCount: apiResponse.changed_slide_numbers.length,
      coherenceWarningsCount: apiResponse.coherence_warnings.length,
      hasPreviewArtifact: !!apiResponse.preview_artifact_path
    })

    return NextResponse.json(apiResponse)

  } catch (error) {
    console.error('[RegenerateAPI] Error in slide regeneration endpoint:', {
      projectId,
      slideId,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined
    })
    
    return Response.json(
      { 
        error: 'Slide regeneration failed',
        message: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    )
  }
}

// GET method for retrieving regeneration history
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

    // Get regeneration history for this slide
    const backendUrl = `${BACKEND_URL}/projects/${projectId}/slides/${slideId}/regenerate/history`
    const response = await fetch(backendUrl, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${session.access_token}`
      }
    })

    if (!response.ok) {
      return NextResponse.json(
        { error: 'Failed to retrieve regeneration history' },
        { status: response.status }
      )
    }

    const historyData = await response.json()
    return NextResponse.json(historyData)

  } catch (error) {
    console.error('Error retrieving regeneration history:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
