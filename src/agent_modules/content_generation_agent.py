"""
Content Generation Agent Module

Agent responsible for generating content for each slide
using dynamic models and contextual awareness of the full presentation.
"""

from typing import Any, Dict, List, Optional, Union, TypedDict

from langchain_core.runnables import RunnableConfig

from ..llm_client import LangchainLLMClient, SlideContent
from ..monitoring import monitor_agent_execution
from ..state import SlideGenerationState
from ..llm_models import SlideSpec
from datetime import datetime


class SlideRender(TypedDict):
    """Response structure for single slide regeneration"""
    slide_number: int
    artifact_path: Optional[str]
    updated_content: Dict[str, Any]
    coherence_score: float
    generation_metadata: Dict[str, Any]


class ContentGenerationAgent:
    """
    Agent responsible for generating content for each slide
    using dynamic models and contextual awareness of the full presentation
    """

    def __init__(self):
        self.name = "content_generator"
        self.llm_client = LangchainLLMClient()

    @monitor_agent_execution("content_generator")
    def execute(
        self, state: SlideGenerationState, config: Optional[RunnableConfig] = None
    ) -> SlideGenerationState:
        """
        Generate content for all slides in the presentation plan with full context

        Args:
            state: Current workflow state
            config: Langchain configuration with callbacks

        Returns:
            Updated state with generated slide contents
        """
        print(f"✍️ {self.name}: Generating slide content...")

        try:
            # Check prerequisites
            presentation_plan = state.get("presentation_plan")
            layouts_info = state.get("layouts_info")

            if not presentation_plan or not layouts_info:
                raise ValueError("Presentation plan and layout info required")

            dynamic_models = state.get("dynamic_models") or {}
            topic = state["topic"]
            approved_outline = state.get("approved_outline")

            # Generate content for all slides with full presentation context
            slide_contents = self._generate_contextual_presentation_content(
                topic=topic,
                presentation_plan=presentation_plan,
                layouts_info=layouts_info,
                dynamic_models=dynamic_models,
                approved_outline=approved_outline,
                config=config,
            )

            # Update state with generated content
            state["slide_contents"] = slide_contents
            state["current_step"] = "content_generation_complete"

            print(f"✅ {self.name}: Generated content for {len(slide_contents)} slides")

            return state

        except Exception as e:
            print(f"❌ {self.name}: Error during content generation: {e}")
            state["error_message"] = f"Content generation failed: {str(e)}"
            state["current_step"] = "error"
            return state

    def _generate_contextual_presentation_content(
        self,
        topic: str,
        presentation_plan,  # Can be either List[SlideSpec] or PresentationPlan object
        layouts_info: Dict[int, Dict[str, Any]],
        dynamic_models: Dict[int, Any],
        approved_outline: Optional[Dict[str, Any]] = None,
        config: Optional[RunnableConfig] = None,
    ) -> List[SlideContent]:
        """
        Generate content for all slides with full presentation context using
        unified generation for better coherence, with HTML-awareness

        Args:
            topic: Presentation topic
            presentation_plan: Complete presentation plan with HTML flags (can be List[SlideSpec] or PresentationPlan)
            layouts_info: Layout information for all slides
            dynamic_models: Dynamic models for content generation

        Returns:
            List of generated slide content with HTML-awareness
        """
        # Handle both List[SlideSpec] and PresentationPlan object
        from ..llm_models import PresentationPlan

        if isinstance(presentation_plan, PresentationPlan):
            slides_to_process = presentation_plan.slides
        else:
            slides_to_process = presentation_plan

        print("  📋 Presentation Outline:")
        for i, slide_spec in enumerate(slides_to_process, 1):
            html_indicator = " (HTML)" if slide_spec.is_html else ""
            print(f"    {i}. {slide_spec.slide_title}{html_indicator}")

        print(
            f"  🔄 Generating ALL {len(slides_to_process)} slides with HTML-awareness..."
        )

        # Use unified generation for better context and coherence with HTML flags
        slide_contents = self.llm_client.generate_unified_presentation_content(
            topic=topic,
            presentation_plan=slides_to_process,  # Pass the slides list
            layouts_info=layouts_info,
            config=config,
        )

        if slide_contents:
            print(f"  ✅ Generated unified content for {len(slide_contents)} slides")
            return slide_contents
        # Print the first 50 characters of each generated slide content for inspection
        if slide_contents:
            for idx, slide_content in enumerate(slide_contents, 1):
                # Get the content dict for this slide
                content_dict = getattr(slide_content, "content", {})
                # Concatenate all placeholder values into a single string
                all_content = " ".join(str(v) for v in content_dict.values())
                preview = all_content[:50]
                print(f"    Slide {idx} content preview: {preview!r}")
        print("  ⚠️ Unified generation failed, falling back to individual generation")
        # Fallback to individual generation if unified fails
        return self._generate_individual_slide_content(
            topic, slides_to_process, layouts_info, dynamic_models, config
        )

    def _generate_individual_slide_content(
        self,
        topic: str,
        presentation_plan,  # Can be either List[SlideSpec] or slides to process
        layouts_info: Dict[int, Dict[str, Any]],
        dynamic_models: Dict[int, Any],
        config: Optional[RunnableConfig] = None,
    ) -> List[SlideContent]:
        """
        Fallback method: Generate content for slides individually
        (used only if unified generation fails)
        """
        slide_contents = []

        print("  🔄 Fallback: Generating slides individually...")

        # Ensure we have a list of slides to process
        slides_to_process = (
            presentation_plan
            if isinstance(presentation_plan, list)
            else presentation_plan.slides
        )

        # Generate content for all slides with awareness of the full presentation
        for i, slide_spec in enumerate(slides_to_process, 1):
            slide_title = slide_spec.slide_title
            print(f"  📝 Generating slide {i}/{len(slides_to_process)}: {slide_title}")

            # Get layout information
            layout_info = layouts_info.get(slide_spec.layout_index)
            if not layout_info:
                error_msg = f"Layout {slide_spec.layout_index} not found"
                raise ValueError(error_msg)

            # Get dynamic model for this layout
            dynamic_model = dynamic_models.get(slide_spec.layout_index)

            # Generate content with full presentation context
            slide_content = self.llm_client.generate_contextual_slide_content(
                layout_info=layout_info,
                topic=topic,
                slide_spec=slide_spec,
                slide_number=i,
                total_slides=len(slides_to_process),
                dynamic_model=dynamic_model,
                config=config,
            )

            if slide_content:
                slide_contents.append(slide_content)
                print(f"  ✅ Generated content for slide {i}")
            else:
                print(f"  ⚠️ Failed to generate content for slide {i}")

        return slide_contents

    # TODO: Add context methods for enhanced slide generation
    # These will pass full presentation context to improve content coherence
    
    def regenerate_slide(
        self, 
        deck_id: str,
        slide_number: int, 
        instructions: Union[str, Dict[str, Any]],
        context: Optional[Dict[str, Any]] = None,
        config: Optional[RunnableConfig] = None
    ) -> SlideRender:
        """
        Regenerate a single slide with edit instructions while preserving context.
        
        This method reuses the existing content generation pipeline for consistency
        while allowing targeted modifications based on review feedback.
        
        Args:
            deck_id: Presentation identifier
            slide_number: Target slide number to regenerate (1-based)
            instructions: Edit instructions (string or structured SlideEdit)
            context: Optional context including neighbor slides and deck summary
            config: Langchain configuration with callbacks
            
        Returns:
            SlideRender with updated slide content and metadata
        """
        print(f"🔄 {self.name}: Regenerating slide {slide_number} for deck {deck_id}")
        
        try:
            # Load presentation context if not provided
            if context is None:
                context = self._load_presentation_context(deck_id, slide_number)
            
            # Get original slide spec and content for reference
            original_slide_spec = context.get("original_slide_spec")
            neighbor_slides = context.get("neighbor_slides", {})
            deck_summary = context.get("deck_summary", "")
            
            if not original_slide_spec:
                raise ValueError(f"Could not load original slide spec for slide {slide_number}")
            
            # Create modified slide spec based on instructions
            modified_slide_spec = self._apply_instructions_to_slide_spec(
                original_slide_spec, instructions, context
            )
            
            # Generate new content using existing pipeline with context awareness
            # Reuse generate_contextual_slide_content but with modification context
            enhanced_slide_spec = self._enhance_slide_spec_with_context(
                modified_slide_spec, neighbor_slides, deck_summary, instructions
            )
            
            # Use existing content generation logic with context preservation
            slide_content = self.llm_client.generate_contextual_slide_content(
                layout_info=context.get("layout_info"),
                topic=context.get("deck_topic", ""),
                slide_spec=enhanced_slide_spec,
                slide_number=slide_number,
                total_slides=context.get("total_slides", 1),
                dynamic_model=context.get("dynamic_model"),
                modification_context={
                    "instructions": instructions,
                    "neighbor_context": neighbor_slides,
                    "deck_summary": deck_summary
                },
                config=config
            )
            
            if not slide_content:
                raise ValueError(f"Failed to generate content for slide {slide_number}")
            
            # Calculate coherence score with neighbors
            coherence_score = self._calculate_coherence_score(
                slide_content, neighbor_slides, deck_summary
            )
            
            # Create slide render result
            result: SlideRender = {
                "slide_number": slide_number,
                "artifact_path": None,  # Will be set by assembly agent in dry_run mode
                "updated_content": slide_content.content if hasattr(slide_content, 'content') else {},
                "coherence_score": coherence_score,
                "generation_metadata": {
                    "instructions_applied": instructions,
                    "context_used": bool(context),
                    "neighbors_considered": list(neighbor_slides.keys()),
                    "generation_timestamp": datetime.now().isoformat()
                }
            }
            
            print(f"✅ {self.name}: Regenerated slide {slide_number} (coherence: {coherence_score:.2f})")
            return result
            
        except Exception as e:
            print(f"❌ {self.name}: Error regenerating slide {slide_number}: {e}")
            raise

    def _load_presentation_context(self, deck_id: str, slide_number: int) -> Dict[str, Any]:
        """
        Load presentation context for single slide regeneration.
        
        Args:
            deck_id: Presentation identifier  
            slide_number: Target slide number
            
        Returns:
            Context dictionary with slide specs, layout info, and neighbors
        """
        # TODO: Integration point - load from state store or file system
        # This will integrate with existing slide storage mechanism
        
        context = {
            "deck_id": deck_id,
            "target_slide": slide_number,
            "original_slide_spec": None,  # Load from presentation_plan
            "layout_info": {},  # Load from layouts_info 
            "neighbor_slides": {},  # Load slides N-1, N+1
            "deck_summary": "",  # Generate or load cached summary
            "deck_topic": "",  # From original generation state
            "total_slides": 0,  # From presentation plan
            "dynamic_model": None  # From dynamic_models
        }
        
        # TODO: Implement actual context loading in Stage 3
        print(f"⚠️ {self.name}: Context loading not yet implemented - using placeholder")
        return context

    def _apply_instructions_to_slide_spec(
        self, 
        original_spec: SlideSpec, 
        instructions: Union[str, Dict[str, Any]], 
        context: Dict[str, Any]
    ) -> SlideSpec:
        """
        Apply user instructions to modify slide specification.
        
        Args:
            original_spec: Original slide specification
            instructions: User's modification instructions
            context: Full presentation context
            
        Returns:
            Modified SlideSpec with user changes applied
        """
        # Create a copy to avoid modifying original
        from copy import deepcopy
        modified_spec = deepcopy(original_spec)
        
        # TODO: Stage 3 - Use LLM to interpret instructions and modify spec
        # For now, apply basic transformations
        if isinstance(instructions, str):
            # Simple string instructions - enhance slide purpose
            modified_spec.detailed_purpose = f"{original_spec.detailed_purpose} | Modified: {instructions}"
        elif isinstance(instructions, dict):
            # Structured instructions from SlideEdit
            action = instructions.get("action", "modify")
            payload = instructions.get("payload", {})
            
            if action == "retitle":
                modified_spec.slide_title = payload.get("new_title", modified_spec.slide_title)
            elif action == "insert_image":
                modified_spec.is_image = True
                modified_spec.image_requirements = payload.get("image_description", "")
            elif action == "insert_html":
                modified_spec.is_html = True
                modified_spec.html_requirements = payload.get("html_description", "")
            # Add more action handlers as needed
        
        return modified_spec

    def _enhance_slide_spec_with_context(
        self,
        slide_spec: SlideSpec,
        neighbor_slides: Dict[int, Any],
        deck_summary: str,
        instructions: Union[str, Dict[str, Any]]
    ) -> SlideSpec:
        """
        Enhance slide spec with neighbor context for coherence preservation.
        
        Args:
            slide_spec: Modified slide specification
            neighbor_slides: Content from adjacent slides
            deck_summary: High-level presentation summary
            instructions: Original user instructions
            
        Returns:
            Enhanced SlideSpec with context awareness
        """
        from copy import deepcopy
        enhanced_spec = deepcopy(slide_spec)
        
        # Add context information to slide purpose for LLM awareness
        context_notes = []
        
        if neighbor_slides:
            context_notes.append(f"Maintain coherence with {len(neighbor_slides)} adjacent slides")
        
        if deck_summary:
            context_notes.append(f"Preserve overall theme: {deck_summary[:100]}...")
        
        if context_notes:
            enhanced_spec.detailed_purpose += f" | Context: {'; '.join(context_notes)}"
        
        return enhanced_spec

    def _calculate_coherence_score(
        self,
        updated_content: Any,
        neighbor_slides: Dict[int, Any],
        deck_summary: str
    ) -> float:
        """
        Calculate coherence score for regenerated slide content.
        
        Args:
            updated_content: Generated slide content
            neighbor_slides: Adjacent slide content for comparison
            deck_summary: Overall presentation theme
            
        Returns:
            Coherence score between 0.0 and 1.0
        """
        # TODO: Stage 3 - Implement semantic coherence analysis
        # For now, return placeholder score
        base_score = 0.8  # Assume good coherence by default
        
        # Simple heuristics for now
        if not neighbor_slides:
            return base_score * 0.9  # Slight penalty for no context
        
        if not deck_summary:
            return base_score * 0.95  # Small penalty for no theme awareness
        
        return base_score

    # TODO: Stage 3 - Add batch regeneration support
    def regenerate_multiple_slides(
        self,
        deck_id: str,
        slide_edits: List[Dict[str, Any]],
        config: Optional[RunnableConfig] = None
    ) -> List[SlideRender]:
        """
        Regenerate multiple slides in a batch for efficiency.
        
        This will optimize for presentations where multiple slides need updates
        by maintaining shared context and reducing redundant operations.
        """
        # Implementation for future batch operations
        pass