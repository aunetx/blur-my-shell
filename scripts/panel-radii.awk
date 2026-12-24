function rule(top, bottom) {
    printf ".bms-panel-radius-%d-%d { border-radius: %dpx %dpx %dpx %dpx !important; }\n", top, bottom, top, top, bottom, bottom
}

BEGIN {
    rule(0, 0)
    for (radius = 1; radius <= 150; radius++) {
        rule(radius, radius)
        rule(radius, 0)
        rule(0, radius)
    }
}
