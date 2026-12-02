import { parseEssayQuestion, splitEssayAnswerForDisplay } from "@/lib/essay";
import type { NewQuestionInput, Question } from "@/lib/types";
import { RichText } from "./RichText";

export function EssayPrompt({
  question,
  titleTag = "h3",
}: {
  question: Question;
  titleTag?: "h2" | "h3";
}) {
  if (question.type !== "essay") {
    const Title = titleTag;
    return <Title><RichText text={question.stem} /></Title>;
  }

  const parsed = parseEssayQuestion(question);
  const visibleParts = parsed.parts.filter((part) => part.label || part.prompt);
  if (!parsed.passage && visibleParts.length <= 1) {
    const Title = titleTag;
    return <Title><RichText text={question.stem} /></Title>;
  }

  return (
    <span className="essay-prompt">
      {parsed.passage ? <span className="essay-passage"><RichText text={parsed.passage} /></span> : null}
      {visibleParts.map((part, index) => (
        <span className="essay-part" key={`${part.label}-${index}`}>
          {part.label ? <b>{part.label}</b> : null}
          <RichText text={part.prompt} />
        </span>
      ))}
    </span>
  );
}

/**
 * A question's answer. An essay whose answer splits cleanly by sub-question
 * label is shown one sub-question per block, matching EssayPrompt; anything
 * else shows `text` as before.
 */
export function AnswerContent({
  question,
  text,
}: {
  question: Pick<NewQuestionInput, "type" | "stem" | "answer" | "explanation">;
  text: string;
}) {
  const parts = question.type === "essay" ? splitEssayAnswerForDisplay(question) : null;
  if (!parts) return <RichText text={text} />;

  return (
    <span className="essay-solution">
      {parts.map((part, index) => (
        <span className="essay-solution-part" key={`${part.label}-${index}`}>
          <b>{part.label}</b>
          <RichText text={part.answer || "（无）"} />
        </span>
      ))}
    </span>
  );
}
