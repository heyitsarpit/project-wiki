grammar CodeSpec

entry SpecFile:
    lines+=SpecLine*;

SpecLine:
    indentation=Indent? content=LineContent? Newline;

terminal Indent:
    / +/;

terminal LineContent:
    /[^ \t\r\n][^\t\r\n]*/;

terminal Newline:
    /\r?\n/;
