// @figlets/lib1/plots: canvas 2D plots for scientific data that take plain arrays: bars/histograms, time
// plots with a live playhead, event-aligned rasters + PSTHs, correlograms, scatter, heatmaps; plus
// the statistics behind them and <CanvasPlot> for custom drawings.
export { CanvasPlot, Bars, Correlogram, EventAligned, TimePlot, Histogram, Scatter, Heatmap, PsthLines, SplitAligned, RowRaster, TimeAxis, DotStrip, PairedLines, niceTicks, label, note, PLOT, type Draw, type Trace, type TrialGroupLike, type RasterRow, type RasterMark, type StripRow, type StripPoint, type PairedItem } from "./plots";
export { correlogram, isiViolationFraction, psth, alignedRows, histogram, quantileRange, alignedCounts, trialMean, smooth, mannWhitney, normalSf, binomialSf, binomialCi, signedRank, kruskalWallis, chiSquareSf } from "./stats";
