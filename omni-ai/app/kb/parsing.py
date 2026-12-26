"""Read uploaded Knowledge Base files.

Tables (CSV; XLSX and XLS first sheet) become ``(columns, rows)``; documents (PDF, DOCX, TXT,
MD) become plain text. Limits keep one upload from exhausting the worker.
"""

import csv
import io
import zipfile
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from itertools import islice
from pathlib import PurePath

MAX_FILE_BYTES = 20 * 1024 * 1024
# Word and Excel files are packed: 20 MB can open to many gigabytes.
MAX_UNPACKED_BYTES = 200 * 1024 * 1024
PACKED_TYPES = frozenset({".xlsx", ".docx"})
UNPACKED_MESSAGE = "The file is larger than 200 MB when unpacked"
MAX_ROWS = 200_000
TOO_MANY_ROWS_MESSAGE = f"A table can have at most {MAX_ROWS:,} rows"
MAX_COLUMNS = 100
MAX_CELL_CHARS = 5_000
TABLE_TYPES = frozenset({".csv", ".xlsx", ".xls"})
NO_DATA_ROWS_MESSAGE = (
    "This spreadsheet has no data rows. Add a header row and at least one row of data, "
    "then re-upload."
)
UNSUPPORTED_SPREADSHEET_MESSAGE = "The spreadsheet format is not supported."
COLUMNS_FIXED_MESSAGE = (
    "Column setup is fixed when you create a source. To change it, replace the file with one "
    "that has the same columns, or delete this source and create a new one."
)
DOCUMENT_TYPES = frozenset({".pdf", ".docx", ".txt", ".md"})


class ParseError(ValueError):
    """The file cannot be used; the message is safe to show to the admin."""


@dataclass(frozen=True)
class Table:
    columns: list[str]
    rows: list[dict[str, str]]


def extension(filename: str) -> str:
    return PurePath(filename or "").suffix.lower()


def _check_size(data: bytes) -> None:
    if not data:
        raise ParseError("The file is empty")
    if len(data) > MAX_FILE_BYTES:
        raise ParseError("The file is larger than 20 MB")


def check_unpacked(filename: str, data: bytes) -> None:
    """Refuses a packed file by the sizes it declares, before anything in it is opened. Reading
    stops at a declared size, so a file cannot lie about it."""
    if extension(filename) not in PACKED_TYPES:
        return
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            total = sum(entry.file_size for entry in archive.infolist())
    except (zipfile.BadZipFile, ValueError, OSError):
        return  # not a packed file at all: the reader says so
    if total > MAX_UNPACKED_BYTES:
        raise ParseError(UNPACKED_MESSAGE)


def _columns(header: list[object]) -> list[str]:
    names = [str(h or "").strip() for h in header]
    if not names or not any(names):
        raise ParseError("The first row must name the columns")
    if len(names) > MAX_COLUMNS:
        raise ParseError(f"A table can have at most {MAX_COLUMNS} columns")
    blanks = [i + 1 for i, n in enumerate(names) if not n]
    if blanks:
        raise ParseError(f"Column {blanks[0]} has no name")
    if len(set(names)) != len(names):
        raise ParseError("Column names must be unique")
    return names


def _cell(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    # PostgreSQL text and JSONB refuse NUL bytes.
    return str(value).replace("\x00", "").strip()[:MAX_CELL_CHARS]


def _rows(columns: list[str], records: Iterable[Sequence[object]]) -> Iterator[dict[str, str]]:
    """The rows that hold something, one at a time."""
    found = 0
    for record in records:
        values = [_cell(v) for v in record]
        if not any(values):
            continue
        found += 1
        if found > MAX_ROWS:
            raise ParseError(TOO_MANY_ROWS_MESSAGE)
        yield {c: (values[i] if i < len(values) else "") for i, c in enumerate(columns)}
    if not found:
        raise ParseError(NO_DATA_ROWS_MESSAGE)


def _xlsx_rows(data: bytes) -> Iterator[Sequence[object]]:
    from openpyxl import load_workbook

    try:
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:  # openpyxl raises several types for a bad file
        raise ParseError(UNSUPPORTED_SPREADSHEET_MESSAGE) from exc
    if not book.worksheets:
        raise ParseError(UNSUPPORTED_SPREADSHEET_MESSAGE)
    rows: Iterator[Sequence[object]] = book.worksheets[0].iter_rows(values_only=True)
    return rows  # only the first tab is used


def _xls_rows(data: bytes) -> Iterator[Sequence[object]]:
    import xlrd

    try:
        book = xlrd.open_workbook(file_contents=data, on_demand=True)
        sheet = book.sheet_by_index(0)  # only the first tab is used
    except Exception as exc:  # xlrd raises several types for a bad or non-xls file
        raise ParseError(UNSUPPORTED_SPREADSHEET_MESSAGE) from exc
    return (sheet.row_values(i) for i in range(sheet.nrows))


def _open_table(filename: str, data: bytes) -> tuple[list[str], Iterator[dict[str, str]]]:
    _check_size(data)
    check_unpacked(filename, data)
    ext = extension(filename)
    if ext == ".csv":
        text = data.decode("utf-8-sig", errors="replace")
        try:
            dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        reader = csv.reader(io.StringIO(text), dialect)
        columns = _columns(list(next(reader, [])))
        return columns, _rows(columns, reader)
    if ext in (".xlsx", ".xls"):
        values = _xlsx_rows(data) if ext == ".xlsx" else _xls_rows(data)
        columns = _columns(list(next(values, ())))
        return columns, _rows(columns, values)
    raise ParseError(UNSUPPORTED_SPREADSHEET_MESSAGE)


def parse_table(filename: str, data: bytes) -> Table:
    try:
        columns, rows = _open_table(filename, data)
        return Table(columns, list(rows))
    except csv.Error as exc:
        raise ParseError("The CSV file cannot be read") from exc


def _count_xlsx_rows(data: bytes) -> int:
    """The filled rows below the header, counted in the packed text: openpyxl builds every cell
    and needs a minute for a large sheet. 0 when the sheet is written in another way."""
    from openpyxl import load_workbook

    sheet = load_workbook(io.BytesIO(data), read_only=True).worksheets[0]
    path = getattr(sheet, "_worksheet_path", "")
    found, rest = 0, b""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        if path not in archive.namelist():
            return 0
        with archive.open(path) as part:
            while chunk := part.read(1 << 20):
                *whole, rest = (rest + chunk).split(b"</row>")
                found += sum(b"<v" in row or b"<t" in row for row in whole)
    return max(0, found - 1)


def peek_table(filename: str, data: bytes, first: int) -> tuple[Table, int]:
    """The columns, the ``first`` rows and the number of rows, without keeping the others."""
    try:
        columns, rows = _open_table(filename, data)
        shown = list(islice(rows, first))
        count = _count_xlsx_rows(data) if extension(filename) == ".xlsx" else 0
        if not count:
            count = len(shown) + sum(1 for _ in rows)
        if count > MAX_ROWS:
            raise ParseError(TOO_MANY_ROWS_MESSAGE)
        return Table(columns, shown), count
    except csv.Error as exc:
        raise ParseError("The CSV file cannot be read") from exc


def parse_document(filename: str, data: bytes, *, peek: bool = False) -> str:
    """The text of a document; with ``peek`` a PDF is read only up to its first page with text."""
    _check_size(data)
    check_unpacked(filename, data)
    ext = extension(filename)
    if ext in (".txt", ".md"):
        text = data.decode("utf-8-sig", errors="replace")
    elif ext == ".pdf":
        from pypdf import PdfReader

        try:
            reader = PdfReader(io.BytesIO(data))
            pages = (page.extract_text() or "" for page in reader.pages)
            text = next((p for p in pages if p.strip()), "") if peek else "\n\n".join(pages)
        except Exception as exc:
            raise ParseError("The PDF cannot be read") from exc
    elif ext == ".docx":
        from docx import Document

        try:
            document = Document(io.BytesIO(data))
        except Exception as exc:
            raise ParseError("The Word file cannot be read") from exc
        parts = [p.text for p in document.paragraphs]
        for table in document.tables:
            parts += [" | ".join(cell.text for cell in row.cells) for row in table.rows]
        text = "\n".join(parts)
    else:
        raise ParseError("Supported files: CSV, XLSX, PDF, DOCX, TXT, MD")
    if not text.strip():
        raise ParseError("No text was found in the file")
    return text
