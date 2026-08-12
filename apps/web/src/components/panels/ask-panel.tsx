// "Ask your usage". Showing the executed query is a product requirement, not a
// debug affordance: the answer is only trustworthy if you can see what it ran.
import { useState } from "react"
import { ChevronDownIcon } from "lucide-react"
import { useAsk } from "@/api/hooks"
import { ApiError } from "@/api/client"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

const MAX_ROWS = 20

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "RATE_LIMITED") return "Give it a minute — rate limited."
    return error.message // 422 renders the API's wording verbatim
  }
  return "Something went wrong."
}

export function AskPanel() {
  const [question, setQuestion] = useState("")
  const ask = useAsk()
  const rows = ask.data?.rows ?? []
  const columns = rows.length > 0 ? Object.keys(rows[0]) : []

  return (
    <Card data-slot="ask">
      <CardHeader>
        <CardTitle>Ask your usage</CardTitle>
        <CardDescription>Questions become a metric query, then an answer.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (question.trim()) ask.mutate(question.trim())
          }}
        >
          <Input
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Ask about your usage — e.g. 'which project cost the most last month?'"
            aria-label="Ask about your usage"
          />
          <Button type="submit" disabled={ask.isPending || question.trim().length === 0}>
            Ask
          </Button>
        </form>

        {ask.isPending ? <Skeleton className="h-5 w-3/4" /> : null}
        {ask.isError ? <p className="text-destructive text-sm">{errorMessage(ask.error)}</p> : null}

        {ask.data ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm">{ask.data.answer}</p>
            <Collapsible>
              <CollapsibleTrigger className="text-muted-foreground flex items-center gap-1 text-xs hover:underline">
                <ChevronDownIcon className="size-3.5" />
                How this was answered
              </CollapsibleTrigger>
              <CollapsibleContent>
                <pre className="bg-muted mt-2 overflow-x-auto rounded-md p-3 text-xs">
                  {JSON.stringify(ask.data.query, null, 2)}
                </pre>
              </CollapsibleContent>
            </Collapsible>
            {rows.length > 0 && rows.length <= MAX_ROWS ? (
              <div className="overflow-x-auto rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {columns.map((column) => (
                        <TableHead key={column}>{column}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row, index) => (
                      <TableRow key={index}>
                        {columns.map((column) => (
                          <TableCell key={column} className="tabular-nums">
                            {row[column] === null || row[column] === undefined
                              ? "–"
                              : String(row[column])}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
