/** Current Django VotingSessions.title is varchar(255); PostgreSQL counts characters, not UTF-16 units. */
import { z } from 'zod';

export const VOTING_SESSION_TITLE_MAX_LENGTH = 255;
export const votingSessionTitleSchema = z.string().min(1, 'A title is required').refine(
  value => Array.from(value).length <= VOTING_SESSION_TITLE_MAX_LENGTH,
  { message: `Title must be at most ${VOTING_SESSION_TITLE_MAX_LENGTH} characters` },
);
