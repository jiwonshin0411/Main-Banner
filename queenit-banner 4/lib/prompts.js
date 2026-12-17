// 모든 프롬프트를 한곳에. 무드/톤은 assets/style 의 레퍼런스 18장을 분석해 문장으로 정리한 것.

export const MOOD_GUIDE = `
VISUAL DIRECTION (match exactly — this is the brand's lookbook look):
- Format: square 1:1 fashion lookbook / e-commerce banner photo, shot on a full-frame camera, 50–85mm lens, eye-level or slightly low angle, shallow-but-not-extreme depth of field. Photographic realism, real skin texture with fine pores, no plastic retouching, no AI gloss.
- Set: minimal studio. Seamless off-white / warm light-grey wall, sometimes a pale concrete floor, OR a quiet bright interior corner with a sheer white curtain and soft window light. Nothing else in frame — no props except, when the pose needs it, a simple white folding chair or plain stool.
- Light: large soft diffused daylight from one side, gentle wrap, soft low-contrast shadows, occasional faint window-light shadow shapes on the wall. Never hard flash, never colored gels.
- Color grade: muted, slightly desaturated, warm-neutral, soft film-like contrast with lifted blacks. The garment is the ONLY saturated color in the frame; everything else is neutral (cream, greige, grey, denim, charcoal, black, chocolate brown).
- Model styling: calm, confident, slightly aloof expression; minimal natural makeup; soft blush; no jewelry or only tiny studs. Hair has natural movement — light flyaway strands or a gentle wind-swept motion is welcome.
- Coordination: pair the product with simple neutral pieces that make it the hero — e.g. wide light-wash or dark raw denim, charcoal or black midi skirt, cream wide trousers, khaki chinos, plain black loafers or simple flats. No logos, no busy prints on the styling pieces.
- Framing: the product must be fully visible and occupy a large part of the frame (roughly knee-up or mid-thigh-up for tops; full body for dresses/bottoms/outerwear when the pose allows). Leave a little breathing room around the figure.
- Absolutely no text, letters, watermarks, logos, borders, or graphic overlays in the image.`;

export const ANALYZE_GARMENT_PROMPT = `You are a senior fashion stylist for a Korean women's fashion platform.
Look at this product thumbnail (it may be a flat-lay, mannequin, ghost-mannequin or worn photo; it may contain several items — the MAIN product is the most prominent one, usually matching the product name).
Product name: "{{NAME}}"

Return JSON:
{
  "category": "top|knit|cardigan|blouse|shirt|tshirt|outer|jacket|coat|vest|dress|skirt|pants|set|other",
  "main_item": "one-sentence precise description of ONLY the main product",
  "colors": ["exact color names, e.g. 'deep plum purple'"],
  "material_texture": "e.g. 'brushed wool-blend knit with fine rib'",
  "construction_details": ["neckline, collar, closures/buttons count & color, pockets, cuffs, hem, length, fit, slits, stitching, small logo patches etc."],
  "fit_silhouette": "e.g. 'cropped boxy, hits at high hip'",
  "body_coverage": "upper|lower|full",
  "season": "SS|FW|all",
  "vibe": ["3-5 mood keywords"],
  "styling_pieces": "the neutral items you would pair with it for the shoot (bottoms/top/shoes), in English",
  "framing": "recommended framing, e.g. 'knee-up' or 'full body'",
  "ignore": "items in the thumbnail that are NOT the product and must not be copied (e.g. 'the inner white t-shirt, the denim pants, the bag') or empty string"
}`;

export const SELECT_PROMPT = `You are the creative director choosing the cast and pose for ONE square lookbook banner.

PRODUCT ANALYSIS:
{{ANALYSIS}}

Image 1 is the product thumbnail.
Image 2 is the model roster (labels M1..M{{NM}}).
The following image(s) are the pose library (labels P1..P{{NP}}).

MODEL ROSTER NOTES:
{{MODELS}}

POSE LIBRARY NOTES:
{{POSES}}

{{AVOID}}
{{EXTRA}}

Choose:
- the model whose look (hair, vibe, age impression) best suits this product's mood and color,
- the pose that best SHOWS THE PRODUCT (e.g. tops/knits need the torso clearly visible and not hidden by arms or knees; outerwear benefits from standing/leaning poses that show length; skirts/pants/dresses need full body and leg visibility; detail-rich items like buttons need a frontal-ish angle) while matching the product's mood.
Reject poses that would hide the key details listed in the analysis.

Return JSON: {"model": "M#", "pose": "P#", "reason_ko": "한국어 2문장 이내로 선택 이유", "scene": "studio_wall|window_curtain|concrete_floor", "styling": "neutral pieces to pair, in English"}`;

export const DESCRIBE_MODEL_PROMPT = `These images show ONE fashion model. Describe her for a casting sheet so a stylist can match her to garments.
Return JSON: {"description": "hair length/style/color, face impression, vibe and what kind of garments/moods she suits — max 40 words, English"}`;

export const DESCRIBE_POSE_PROMPT = `This is a pose reference photo. Ignore the person's identity and clothes; describe only the body pose and framing.
Return JSON: {"description": "max 30 words: body position, arms/hands, head direction, gaze", "posture": "standing|leaning|sitting_floor|sitting_chair|squatting|walking|dynamic", "framing": "close-up|waist-up|knee-up|full-body", "best_for": "which garment types this pose shows well and which it hides"}`;

export function buildGenerationPrompt({ analysis, model, pose, selection, styleCount, identityCount, extra }) {
  let n = 1;
  const idx = {};
  idx.garment = n++;
  idx.identity = Array.from({ length: identityCount }, () => n++);
  idx.pose = n++;
  idx.style = Array.from({ length: styleCount }, () => n++);
  const range = (a) => (a.length === 1 ? `Image ${a[0]}` : `Images ${a[0]}–${a[a.length - 1]}`);

  return `Create ONE photorealistic square fashion lookbook photograph.

REFERENCE IMAGES (in order):
- Image ${idx.garment} = THE PRODUCT. This exact garment must appear on the model.
- ${range(idx.identity)} = THE MODEL'S IDENTITY (same woman). Reproduce her face, facial proportions, skin tone, and hair faithfully — she must be clearly recognizable as this exact person.
- Image ${idx.pose} = POSE REFERENCE ONLY. Copy the body pose, limb positions, head tilt, gaze direction and camera framing. Do NOT copy that person's face, hair, clothes or background.
${idx.style.length ? `- ${range(idx.style)} = MOOD / LIGHT / COLOR-GRADE REFERENCE ONLY. Copy the lighting, set style and color grading. Do NOT copy any person, face or clothing from these.` : ''}

PRODUCT FIDELITY (highest priority):
- Main item: ${analysis.main_item}
- Colors: ${(analysis.colors || []).join(', ')}
- Material/texture: ${analysis.material_texture}
- Details that must match exactly: ${(analysis.construction_details || []).join('; ')}
- Fit/silhouette: ${analysis.fit_silhouette}
Keep the exact color (no hue shift), knit/weave texture, neckline, closures and their count, trims, proportions and length. Drape it naturally on the body with realistic folds for the pose.
${analysis.ignore ? `Do NOT reproduce these other items from the product photo: ${analysis.ignore}.` : ''}

STYLING: ${selection.styling || analysis.styling_pieces}
SCENE: ${{ studio_wall: 'seamless off-white studio wall', window_curtain: 'bright quiet interior corner with sheer white curtain and soft window light', concrete_floor: 'off-white wall with pale concrete floor' }[selection.scene] || 'seamless off-white studio wall'}.
POSE: ${pose.description || 'as in the pose reference'}. Adjust hands/arms slightly if needed so the product's key details stay visible.
${MOOD_GUIDE}

Anatomy must be correct: natural hands with five fingers, correct limb count, realistic proportions.
${extra ? `\nADDITIONAL DIRECTION FROM THE ART DIRECTOR:\n${extra}` : ''}`;
}

export const QA_PROMPT = `You are a strict QA reviewer for fashion lookbook images.
Image 1 = the product photo (ground truth for the garment).
Image 2 = the model identity reference (ground truth for the face).
Image 3 = the GENERATED image to review.
Product: {{MAIN}}

Score 1-10 and return JSON:
{
  "garment_fidelity": n,   // color, texture, neckline, closures, length, proportions vs Image 1
  "identity": n,           // is the face clearly the same woman as Image 2
  "artifacts": n,          // 10 = no anatomy errors, no text/watermark, no melted details
  "mood": n,               // minimal off-white studio, soft daylight, muted warm-neutral grade
  "issues": ["concise English fix instructions for the image generator, empty if none"],
  "summary_ko": "한국어 1문장 평가"
}`;

export const EDIT_PROMPT = (instruction) => `Edit Image 1 (a fashion lookbook photo) according to this instruction from the art director (may be in Korean): "${instruction}".
Keep everything else identical — same woman, same garment with exact colors and details, same lighting and color grade, square framing, photoreal quality. No text or logos.
Image 2 (if present) is the original product photo: the garment must stay faithful to it.`;
