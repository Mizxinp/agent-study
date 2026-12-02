import { z } from 'zod';
import { choices } from './fixtures';

export const item = z.object({ label: z.string(), value: z.number() });
export const choiceEnum = z.object({ enum: z.enum(choices) });
export const choiceResult = z.object({ result: z.enum(choices) });
export const arrayResult = z.object({ elements: z.array(item) });
