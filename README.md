# Game of Life entropy lab

A browser app that runs Conway's Game of Life and similar rules, measures entropy across the board and inside regions, and tests thousands of starting conditions. It is plain HTML, CSS and JavaScript with no build step.

## Run it

```
npm start     # serves the folder at http://localhost:8000
npm test      # needs Node 22 or later
```

## Host it on GitHub Pages

In the repository, open **Settings > Pages**, set the source to **Deploy from a branch**, and choose `main` and `/ (root)`. The site appears at `https://hachat.github.io/conway-gol/`.

## What is measured

- **Entropy** is the Shannon entropy of the 2 × 2 blocks (or single cells) in an area, scaled to run from 0 to 1 bit per cell. It is never negative.
- **Change in entropy** compares an area with itself 12 generations earlier. Negative values, marked in red, mean the area is becoming more ordered.
- **Information storage** is the [local active information storage](https://arxiv.org/abs/0811.2690) of each cell, using its last four states. It is negative where a cell's past was misleading about its next state.

Regions can be drawn by hand or found automatically. Clusters groups live cells that are close together. High local entropy applies Otsu's threshold to the entropy map. Neither uses a trained model.

In an experiment, each starting condition runs twice from the moment of the clicks: once with the added points and once without. The seed makes every run repeatable.
