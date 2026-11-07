const { z } = require('zod');

const DepartmentSeedSchema = z.object({
    university_key: z.string().min(1),
    university_name: z.string().min(1),
    department_name: z.string().min(1),
    department_url: z.string().url(),
    source_pdf: z.string().min(1)
});

const CourseTermSchema = z.object({
    year_number: z.number().int().min(1).max(8),
    semester: z.enum(['guz', 'bahar', 'yaz']),
    year_label: z.string().min(1)
});

const CourseSchema = z.object({
    course_name: z.string().min(1),
    course_slug: z.string().min(1),
    course_url: z.string().url(),
    year_number: z.number().int().min(1).max(8),
    semester: z.enum(['guz', 'bahar', 'yaz']),
    year_label: z.string().min(1)
});

const ExamIdentitySchema = z.object({
    exam_year_label: z.string().min(1),
    exam_type: z.enum(['vize', 'final', 'butunleme', 'tek_ders', 'yaz_okulu', 'diger']),
    title: z.string().min(1)
});

const ExamSchema = z.object({
    exam_name: z.string().min(1),
    exam_url: z.string().url(),
    exam_year_label: z.string().min(1),
    exam_type: z.enum(['vize', 'final', 'butunleme', 'tek_ders', 'yaz_okulu', 'diger']),
    title: z.string().min(1)
});

const QuestionSchema = z.object({
    question_no: z.number().int().positive().nullable().default(null),
    question_text: z.string().min(1),
    option_a: z.string().min(1).nullable(),
    option_b: z.string().min(1).nullable(),
    option_c: z.string().min(1).nullable(),
    option_d: z.string().min(1).nullable(),
    option_e: z.string().min(1).nullable().default(null),
    correct_option: z.enum(['A', 'B', 'C', 'D', 'E']).nullable()
});

module.exports = {
    DepartmentSeedSchema,
    CourseTermSchema,
    CourseSchema,
    ExamIdentitySchema,
    ExamSchema,
    QuestionSchema
};
