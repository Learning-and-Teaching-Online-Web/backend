export type QuizDifficulty = 'easy' | 'medium' | 'hard';

export interface AiQuizOption {
  content: string;
  is_correct: boolean;
}

export interface AiQuizQuestion {
  question_text: string;
  explanation: string;
  options: AiQuizOption[];
}

export interface GeneratedQuizPayload {
  title: string;
  questions: AiQuizQuestion[];
}

export interface GenerateQuizPromptParams {
  topic: string;
  difficulty?: QuizDifficulty;
  numQuestions?: number;
  courseTitle?: string;
  lessonTitle?: string;
  lessonSummaryContext?: string;
}

export interface AiGenerationOptions {
  model?: string;
  systemInstruction?: string;
  temperature?: number;
}
