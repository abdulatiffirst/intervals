/** Categories and tags. */
import type { Category, Tag } from '../../shared/types.ts'
import type { Sql } from '../db/database.ts'
import { AppError, notFound } from '../errors.ts'
import type { Ctx } from './context.ts'

const asUser = <T>(ctx: Ctx, fn: (sql: Sql) => Promise<T>) => ctx.db.asUser(ctx.userId, fn)

async function unique<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw new AppError(409, 'name_taken', `A ${what} with this name already exists.`)
    throw error
  }
}

const CATEGORIES = `select c.id, c.name, c.color, (select count(*)::int from topics t where t.category_id = c.id) as "topicCount" from categories c`
const TAGS = `select g.id, g.name, (select count(*)::int from topic_tags tt where tt.tag_id = g.id) as "topicCount" from tags g`

export const listCategories = (ctx: Ctx) => asUser(ctx, (sql) => sql.query<Category>(`${CATEGORIES} order by lower(c.name)`))
export const listTags = (ctx: Ctx) => asUser(ctx, (sql) => sql.query<Tag>(`${TAGS} order by lower(g.name)`))

export const createCategory = (ctx: Ctx, input: { name: string; color: string }) => unique('category', () => asUser(ctx, async (sql) => {
  const [row] = await sql.query<{ id: string }>('insert into categories (name, color) values ($1, $2) returning id', [input.name, input.color.toUpperCase()])
  return (await sql.query<Category>(`${CATEGORIES} where c.id = $1::uuid`, [row!.id]))[0]!
}))

export const updateCategory = (ctx: Ctx, id: string, input: { name?: string; color?: string }) => unique('category', () => asUser(ctx, async (sql) => {
  await sql.query('update categories set name = coalesce($2, name), color = coalesce($3, color) where id = $1::uuid', [id, input.name ?? null, input.color?.toUpperCase() ?? null])
  const [row] = await sql.query<Category>(`${CATEGORIES} where c.id = $1::uuid`, [id])
  if (!row) throw notFound('Category')
  return row
}))

/** Its topics stay and become uncategorised (foreign key: on delete set null). */
export const deleteCategory = (ctx: Ctx, id: string) => asUser(ctx, async (sql) => {
  if ((await sql.query('delete from categories where id = $1::uuid returning id', [id])).length === 0) throw notFound('Category')
})

export const createTag = (ctx: Ctx, name: string) => unique('tag', () => asUser(ctx, async (sql) => {
  const [row] = await sql.query<{ id: string }>('insert into tags (name) values ($1) returning id', [name])
  return { id: row!.id, name, topicCount: 0 } satisfies Tag
}))

export const renameTag = (ctx: Ctx, id: string, name: string) => unique('tag', () => asUser(ctx, async (sql) => {
  await sql.query('update tags set name = $2 where id = $1::uuid', [id, name])
  const [row] = await sql.query<Tag>(`${TAGS} where g.id = $1::uuid`, [id])
  if (!row) throw notFound('Tag')
  return row
}))

/** Removes the tag from its topics; the topics stay. */
export const deleteTag = (ctx: Ctx, id: string) => asUser(ctx, async (sql) => {
  if ((await sql.query('delete from tags where id = $1::uuid returning id', [id])).length === 0) throw notFound('Tag')
})
