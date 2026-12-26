import { ScriptReviewDialog } from './ScriptReviewDialog';
import { useScriptReviews } from './scriptReview.store';

/** Shows the questions about scripts one after the other, over whatever is sent or run. */
export function ScriptReviewHost() {
  const review = useScriptReviews(s => s.waiting[0]);
  return review && <ScriptReviewDialog key={review.id} review={review} />;
}
