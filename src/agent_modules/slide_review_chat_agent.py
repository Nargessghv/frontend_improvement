"""
Slide Review Chat Agent Module

Agent responsible for post-generation slide review and modification through
conversational interface. Handles individual slide targeting, coherence
preservation, and edit planning without breaking existing generation workflow.

Types:
    SlideEdit: TypedDict for slide modification operations
        - slide: int (slide number to modify)
        - action: Literal["retitle", "replace_bullets", "insert_image", "remove_image", "insert_after", "delete"]
        - payload: dict (action-specific parameters)
    
    ReviewPlan: Response structure for review_message
        - target_slide: int | None
        - suggested_edits: list[SlideEdit]
        - why: str (rationale)
        - risks: list[str] (coherence risks)
        - requires_regen: bool
    
    ApplyResult: Response structure for apply_edits
        - preview_artifact_path: str | None (dry run preview)
        - applied: bool
        - changed_slide_numbers: list[int]
        - coherence_warnings: list[str]
"""

from typing import Any, Dict, List, Optional, Literal, TypedDict
from langchain_core.runnables import RunnableConfig
from datetime import datetime
import os
import tempfile
import json
from pathlib import Path

from ..monitoring import monitor_agent_execution
from ..state import SlideGenerationState
from ..llm_client import SlideContent


class SlideEdit(TypedDict):
    """Structure for individual slide modification operations"""
    slide: int
    action: Literal["retitle", "replace_bullets", "insert_image", "remove_image", "insert_after", "delete"]
    payload: Dict[str, Any]


class ReviewPlan(TypedDict):
    """Response structure for review message analysis"""
    target_slide: Optional[int]
    suggested_edits: List[SlideEdit]
    why: str
    risks: List[str]
    requires_regen: bool


class ApplyResult(TypedDict):
    """Response structure for edit application"""
    preview_artifact_path: Optional[str]
    applied: bool
    changed_slide_numbers: List[int]
    coherence_warnings: List[str]


class SlideReviewChatAgent:
    """
    Agent responsible for post-generation slide review and modification
    through conversational interface with coherence preservation.
    """

    def __init__(self, generator=None, state_store=None, logger=None, summarizer=None):
        """
        Initialize the slide review chat agent.
        
        Args:
            generator: Content generation service (injected dependency)
            state_store: State persistence service (injected dependency)
            logger: Logging service (injected dependency)
            summarizer: Content summarization service (injected dependency)
        """
        self.name = "slide_review_chat"
        self.generator = generator  # TODO: Wire to ContentGenerationAgent in Stage 2
        self.state_store = state_store  # TODO: Wire to state persistence in Stage 2
        self.logger = logger  # TODO: Wire to monitoring in Stage 2
        self.summarizer = summarizer  # TODO: Wire to summarization service in Stage 2

    @monitor_agent_execution("slide_review_chat")
    def review_message(
        self, 
        user_text: str, 
        slide_number: Optional[int], 
        deck_id: str,
        config: Optional[RunnableConfig] = None
    ) -> ReviewPlan:
        """
        Analyze user review message and create modification plan.
        
        Args:
            user_text: User's review message/request
            slide_number: Target slide number (None for general feedback)
            deck_id: Presentation identifier
            config: Langchain configuration with callbacks
            
        Returns:
            ReviewPlan with suggested edits and risk assessment
        """
        print(f"🔍 {self.name}: Analyzing review message for deck {deck_id}")
        
        try:
            # Get deck context for coherence analysis
            deck_summary = self._summarize_deck(deck_id)
            
            # Get neighbor context if slide number specified
            neighbor_context = {}
            if slide_number is not None:
                neighbor_context = self._neighbor_context(deck_id, slide_number)
            
            # TODO: Stage 2 - Use LLM to analyze user request and generate edit plan
            # For now, return stub response
            plan: ReviewPlan = {
                "target_slide": slide_number,
                "suggested_edits": [],
                "why": f"Analysis of request: '{user_text}' for slide {slide_number}",
                "risks": ["TODO: Implement coherence risk analysis in Stage 2"],
                "requires_regen": False
            }
            
            print(f"✅ {self.name}: Generated review plan with {len(plan['suggested_edits'])} edits")
            return plan
            
        except Exception as e:
            print(f"❌ {self.name}: Error analyzing review message: {e}")
            return {
                "target_slide": slide_number,
                "suggested_edits": [],
                "why": f"Error analyzing request: {str(e)}",
                "risks": ["Failed to analyze coherence"],
                "requires_regen": False
            }

    def plan_to_edits(self, plan: ReviewPlan) -> List[SlideEdit]:
        """
        Convert review plan to executable slide edits.
        
        Args:
            plan: Review plan from review_message
            
        Returns:
            List of SlideEdit operations
        """
        return plan["suggested_edits"]

    def apply_edits(
        self, 
        deck_id: str, 
        edits: List[SlideEdit], 
        dry_run: bool = False,
        preview_dir: Optional[str] = None
    ) -> ApplyResult:
        """
        Apply slide edits with coherence validation using content generation pipeline.
        
        Args:
            deck_id: Presentation identifier
            edits: List of slide modifications to apply
            dry_run: If True, only generate preview without applying
            preview_dir: Optional directory for preview artifacts
            
        Returns:
            ApplyResult with application status and warnings
        """
        print(f"🔧 {self.name}: Applying {len(edits)} edits to deck {deck_id} (dry_run={dry_run})")
        
        try:
            changed_slides = []
            coherence_warnings = []
            preview_artifact_path = None
            
            # Set up preview directory if dry run
            if dry_run:
                if preview_dir is None:
                    preview_dir = tempfile.mkdtemp(prefix=f"slide_preview_{deck_id}_")
                preview_artifact_path = os.path.join(preview_dir, f"preview_{datetime.now().strftime('%Y%m%d_%H%M%S')}.json")
                print(f"  📋 Preview mode: artifacts will be saved to {preview_artifact_path}")
            
            # Import content generation agent for regeneration
            from .content_generation_agent import ContentGenerationAgent
            content_agent = ContentGenerationAgent()
            
            preview_results = []
            
            for edit in edits:
                slide_num = edit["slide"]
                print(f"  🔄 Processing edit for slide {slide_num}: {edit['action']}")
                
                # Get before context for coherence validation
                before_context = self._neighbor_context(deck_id, slide_num)
                
                try:
                    # Use content generation agent to regenerate the slide
                    slide_render = content_agent.regenerate_slide(
                        deck_id=deck_id,
                        slide_number=slide_num,
                        instructions=edit,
                        context=before_context
                    )
                    
                    changed_slides.append(slide_num)
                    
                    # Enhanced coherence validation
                    slide_coherence_warnings = self._validate_slide_coherence(
                        slide_render, before_context, deck_id, slide_num
                    )
                    coherence_warnings.extend(slide_coherence_warnings)
                    
                    # Store preview data if dry run
                    if dry_run:
                        preview_results.append({
                            "slide_number": slide_num,
                            "edit": edit,
                            "render_result": slide_render,
                            "before_context": before_context,
                            "coherence_warnings": slide_coherence_warnings
                        })
                    
                    print(f"  ✅ Successfully processed slide {slide_num}")
                    
                except Exception as slide_error:
                    print(f"  ❌ Failed to process slide {slide_num}: {slide_error}")
                    coherence_warnings.append(f"Slide {slide_num}: Generation failed - {str(slide_error)}")
            
            # Save preview artifacts if dry run
            if dry_run and preview_artifact_path:
                preview_data = {
                    "deck_id": deck_id,
                    "timestamp": datetime.now().isoformat(),
                    "edits_applied": edits,
                    "preview_results": preview_results,
                    "coherence_warnings": coherence_warnings,
                    "changed_slide_numbers": changed_slides
                }
                
                os.makedirs(os.path.dirname(preview_artifact_path), exist_ok=True)
                with open(preview_artifact_path, 'w') as f:
                    json.dump(preview_data, f, indent=2, default=str)
                print(f"  💾 Preview artifacts saved to {preview_artifact_path}")
            
            print(f"✅ {self.name}: Edit application complete - {len(changed_slides)} slides modified")
            return ApplyResult(
                preview_artifact_path=preview_artifact_path,
                applied=not dry_run,  # Only mark as applied if not dry run
                changed_slide_numbers=changed_slides,
                coherence_warnings=coherence_warnings
            )
            
        except Exception as e:
            print(f"❌ {self.name}: Error applying edits: {e}")
            return {
                "preview_artifact_path": None,
                "applied": False,
                "changed_slide_numbers": [],
                "coherence_warnings": [f"Application failed: {str(e)}"]
            }

    def _coherence_check(self, before_ctx: Dict[str, Any], after_slide: Dict[str, Any]) -> List[str]:
        """
        Perform detailed coherence analysis between original context and updated slide.
        
        Args:
            before_ctx: Context before modification (includes neighbors)
            after_slide: SlideRender result after regeneration
            
        Returns:
            List of specific coherence warning messages
        """
        warnings = []
        
        try:
            # Check coherence score threshold
            coherence_score = after_slide.get("coherence_score", 0.0)
            
            if coherence_score < 0.5:
                warnings.append("Major coherence break detected - content significantly diverges from presentation theme")
            elif coherence_score < 0.7:
                warnings.append("Coherence concern - modified content may not flow well with adjacent slides")
            
            # Check for major content type changes
            slide_number = after_slide.get("slide_number")
            original_content = before_ctx.get("target_slide_content", {})
            updated_content = after_slide.get("updated_content", {})
            
            # TODO: Stage 3 - Add semantic analysis of content changes
            # For now, use simple heuristics
            
            # Check if slide purpose dramatically changed
            generation_metadata = after_slide.get("generation_metadata", {})
            instructions = generation_metadata.get("instructions_applied", "")
            
            if isinstance(instructions, dict):
                action = instructions.get("action", "")
                if action in ["delete", "replace_all"]:
                    warnings.append(f"Slide {slide_number}: Major structural change may affect presentation flow")
            
            # Check neighbor consistency
            neighbor_slides = before_ctx.get("neighbor_slides", {})
            if neighbor_slides:
                # Simple check: ensure we're not creating dramatic style inconsistencies
                # TODO: More sophisticated analysis in Stage 3
                pass
            
        except Exception as e:
            warnings.append(f"Coherence analysis failed: {str(e)}")
        
        return warnings

    def _neighbor_context(self, deck_id: str, slide_number: int, radius: int = 1) -> Dict[str, Any]:
        """
        Get context from neighboring slides for coherence analysis.
        
        Args:
            deck_id: Presentation identifier
            slide_number: Target slide number
            radius: Number of slides before/after to include
            
        Returns:
            Dictionary with slide content and metadata
        """
        # TODO: Stage 3 - Implement actual slide content loading
        # This will integrate with existing slide storage/state
        return {
            "deck_id": deck_id,
            "target_slide": slide_number,
            "target_slide_content": {},  # Current slide content
            "before_slides": {},  # slides [slide_number-radius : slide_number]
            "after_slides": {},   # slides [slide_number+1 : slide_number+radius+1]
            "neighbor_slides": {},  # Combined before + after for easy access
            "deck_summary": f"Placeholder summary for deck {deck_id}",
            "total_slides": 0,  # Will be loaded from presentation state
            "layout_info": {},  # Layout information for the target slide
            "dynamic_model": None  # Dynamic model for content generation
        }

    def _summarize_deck(self, deck_id: str) -> str:
        """
        Generate high-level summary of presentation for context.
        
        Args:
            deck_id: Presentation identifier
            
        Returns:
            String summary of presentation theme and flow
        """
        # TODO: Stage 2 - Implement actual deck summarization
        # This will use the injected summarizer service
        return f"Placeholder deck summary for {deck_id}"

    def _validate_coherence(self, before_ctx: Dict[str, Any], after_ctx: Dict[str, Any]) -> List[str]:
        """
        Validate presentation coherence after modifications.
        
        Args:
            before_ctx: Context before modifications
            after_ctx: Context after modifications
            
        Returns:
            List of coherence warning messages
        """
        warnings = []
        
        # TODO: Stage 2 - Implement coherence validation logic
        # This will compare themes, transitions, and narrative flow
        
        return warnings

    def _validate_slide_coherence(
        self, 
        slide_render: Dict[str, Any], 
        before_context: Dict[str, Any],
        deck_id: str,
        slide_num: int
    ) -> List[str]:
        """
        Enhanced coherence validation with multiple analysis layers.
        
        Args:
            slide_render: Generated slide content and metadata
            before_context: Context from neighboring slides
            deck_id: Presentation identifier
            slide_num: Slide number being validated
            
        Returns:
            List of coherence warning messages
        """
        warnings = []
        
        # Layer 1: Quantitative coherence score validation
        coherence_score = slide_render.get("coherence_score", 0.0)
        if coherence_score < 0.6:
            warnings.append(
                f"Slide {slide_num}: CRITICAL coherence issue (score: {coherence_score:.2f}) - "
                f"Major disruption to presentation flow likely"
            )
        elif coherence_score < 0.7:
            warnings.append(
                f"Slide {slide_num}: LOW coherence (score: {coherence_score:.2f}) - "
                f"May disrupt presentation flow"
            )
        elif coherence_score < 0.8:
            warnings.append(
                f"Slide {slide_num}: MODERATE coherence concern (score: {coherence_score:.2f}) - "
                f"Minor flow disruption possible"
            )
        
        # Layer 2: Contextual coherence check using helper method
        contextual_issues = self._coherence_check(before_context, slide_render)
        warnings.extend(contextual_issues)
        
        # Layer 3: Transition coherence validation
        transition_warnings = self._validate_slide_transitions(
            slide_render, before_context, slide_num
        )
        warnings.extend(transition_warnings)
        
        # Layer 4: Theme consistency validation
        theme_warnings = self._validate_theme_consistency(
            slide_render, deck_id, slide_num
        )
        warnings.extend(theme_warnings)
        
        return warnings
    
    def _validate_slide_transitions(
        self, 
        slide_render: Dict[str, Any], 
        before_context: Dict[str, Any],
        slide_num: int
    ) -> List[str]:
        """
        Validate smooth transitions between slides.
        
        Args:
            slide_render: Generated slide content
            before_context: Neighboring slide context
            slide_num: Current slide number
            
        Returns:
            List of transition-related warnings
        """
        warnings = []
        
        # TODO: Stage 6 - Implement semantic transition analysis
        # For now, basic content gap detection
        updated_content = slide_render.get("updated_content", {})
        neighbors = before_context.get("neighbor_slides", {})
        
        # Check for abrupt topic changes
        if neighbors and updated_content:
            # Simple heuristic: check if slide introduces completely new concepts
            # without proper transition language
            # (This would be enhanced with semantic analysis in Stage 6)
            
            prev_slide = neighbors.get(slide_num - 1)
            next_slide = neighbors.get(slide_num + 1)
            
            if prev_slide and "title" in updated_content:
                # Basic keyword overlap check
                # TODO: Replace with semantic similarity in Stage 6
                warnings.append(
                    f"Slide {slide_num}: Consider adding transition language to "
                    f"connect with previous slide content"
                )
        
        return warnings
    
    def _validate_theme_consistency(
        self, 
        slide_render: Dict[str, Any], 
        deck_id: str,
        slide_num: int
    ) -> List[str]:
        """
        Validate consistency with overall presentation theme.
        
        Args:
            slide_render: Generated slide content
            deck_id: Presentation identifier  
            slide_num: Current slide number
            
        Returns:
            List of theme consistency warnings
        """
        warnings = []
        
        # TODO: Stage 6 - Implement comprehensive theme analysis
        # For now, basic content style validation
        updated_content = slide_render.get("updated_content", {})
        
        # Basic style consistency checks
        if updated_content:
            # Check for dramatic style changes that might break presentation flow
            # (This would be enhanced with style vector analysis in Stage 6)
            warnings.append(
                f"Slide {slide_num}: Verify visual style consistency with "
                f"overall presentation theme"
            )
        
        return warnings
    
    def _cleanup_previews(self, preview_dir: Optional[str] = None, max_age_hours: int = 24) -> None:
        """
        Clean up old preview artifacts to manage storage usage.
        
        Args:
            preview_dir: Directory containing preview artifacts (None for default temp dir)
            max_age_hours: Maximum age of preview files before cleanup
        """
        # TODO: Stage 6 - Implement automatic preview cleanup
        # This should include:
        # 1. Scan preview directories for old artifacts
        # 2. Remove files older than max_age_hours
        # 3. Clean up empty directories
        # 4. Log cleanup operations for monitoring
        # 5. Handle concurrent access safely
        
        print(f"🧹 {self.name}: Preview cleanup scheduled (TODO: implement in Stage 6)")
        pass
