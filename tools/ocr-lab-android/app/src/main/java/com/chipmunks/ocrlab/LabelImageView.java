package com.chipmunks.ocrlab;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Photo preview; annotation gestures are enabled only in the dedicated teaching screen. */
final class LabelImageView extends View {
    interface OnLineTapListener { void onLineTap(TextLine line); }
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint border = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF bounds = new RectF();
    private final GestureDetector gestures;
    private final ScaleGestureDetector scaling;
    private Bitmap image;
    private boolean annotationMode;
    private List<TextLine> lines = Collections.emptyList();
    private List<TextLine> assigned = Collections.emptyList();
    private TextLine selected;
    private OnLineTapListener listener;
    private float zoom = 1f, panX, panY;
    private AnnotationGeometry.Placement placement = new AnnotationGeometry.Placement(0, 0, 0, 0, 0, 0);

    LabelImageView(Context context) {
        super(context);
        setContentDescription("本次识别的标签照片");
        border.setStrokeWidth(LabUi.dp(context, 2));
        scaling = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override public boolean onScale(ScaleGestureDetector detector) {
                float previous = zoom;
                zoom = Math.max(1f, Math.min(4f, zoom * detector.getScaleFactor()));
                float factor = zoom / previous;
                panX = (panX + getWidth() / 2f - detector.getFocusX()) * factor
                        - getWidth() / 2f + detector.getFocusX();
                panY = (panY + getHeight() / 2f - detector.getFocusY()) * factor
                        - getHeight() / 2f + detector.getFocusY();
                updateBounds(); invalidate(); return true;
            }
        });
        gestures = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent event) { return true; }
            @Override public boolean onSingleTapConfirmed(MotionEvent event) {
                TextLine line = findLine(event.getX(), event.getY());
                if (line != null && listener != null) listener.onLineTap(line);
                performClick();
                return true;
            }
            @Override public boolean onDoubleTap(MotionEvent event) {
                zoom = zoom > 1.05f ? 1f : 2.5f;
                panX = panY = 0;
                updateBounds(); invalidate(); return true;
            }
            @Override public boolean onScroll(MotionEvent first, MotionEvent current, float dx, float dy) {
                if (scaling.isInProgress() || zoom <= 1f) return false;
                panX -= dx; panY -= dy;
                updateBounds(); invalidate(); return true;
            }
        });
    }

    void display(Bitmap bitmap) {
        image = bitmap; selected = null; zoom = 1f; panX = panY = 0;
        requestLayout();
        invalidate();
    }

    void enableAnnotations(OnLineTapListener handler) {
        annotationMode = true; listener = handler;
        setContentDescription("标签样图，可双指放大或双击放大与还原，放大后拖动，点击文字指定字段");
        requestLayout();
    }

    void showAnnotations(List<TextLine> candidates, List<TextLine> bindings) {
        lines = Collections.unmodifiableList(new ArrayList<>(candidates));
        assigned = Collections.unmodifiableList(new ArrayList<>(bindings));
        selected = null; invalidate();
    }

    void selectAnnotation(TextLine line) { selected = line; invalidate(); }

    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        int width = MeasureSpec.getSize(widthSpec);
        int wanted = image == null ? 0 : Math.round((float) width * image.getHeight() / image.getWidth());
        int height = annotationMode && image != null ? LabUi.dp(getContext(), 360)
                : Math.min(wanted, LabUi.dp(getContext(), 280));
        setMeasuredDimension(resolveSize(width, widthSpec), resolveSize(height, heightSpec));
    }

    private void updateBounds() {
        if (image == null || image.isRecycled()) { bounds.setEmpty(); return; }
        placement = AnnotationGeometry.place(image.getWidth(), image.getHeight(), getWidth(), getHeight(), zoom, panX, panY);
        panX = placement.panX; panY = placement.panY;
        bounds.set(placement.left, placement.top, placement.right, placement.bottom);
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (image == null || image.isRecycled() || getWidth() == 0 || getHeight() == 0) return;
        updateBounds();
        canvas.save(); canvas.clipRect(0, 0, getWidth(), getHeight());
        canvas.drawBitmap(image, null, bounds, paint);
        if (annotationMode) {
            for (TextLine line : assigned) drawHighlight(canvas, line, 0x252964AA, 0xFF2964AA);
            if (selected != null) drawHighlight(canvas, selected, 0x33D58619, 0xFFD58619);
        }
        canvas.restore();
    }

    private RectF lineBounds(TextLine line) {
        return new RectF(bounds.left + bounds.width() * line.left / 1000f,
                bounds.top + bounds.height() * line.top / 1000f,
                bounds.left + bounds.width() * line.right / 1000f,
                bounds.top + bounds.height() * line.bottom / 1000f);
    }

    private void drawHighlight(Canvas canvas, TextLine line, int fill, int stroke) {
        RectF rectangle = lineBounds(line);
        border.setStyle(Paint.Style.FILL); border.setColor(fill); canvas.drawRect(rectangle, border);
        border.setStyle(Paint.Style.STROKE); border.setColor(stroke); canvas.drawRect(rectangle, border);
    }

    private TextLine findLine(float x, float y) {
        updateBounds();
        return AnnotationGeometry.hit(placement, lines, x, y, LabUi.dp(getContext(), 6));
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        if (!annotationMode || image == null) return super.onTouchEvent(event);
        int action = event.getActionMasked();
        if (getParent() != null && (zoom > 1.01f || event.getPointerCount() > 1)) {
            getParent().requestDisallowInterceptTouchEvent(true);
        }
        scaling.onTouchEvent(event);
        gestures.onTouchEvent(event);
        if ((action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) && getParent() != null) {
            getParent().requestDisallowInterceptTouchEvent(false);
        }
        return true;
    }

    @Override public boolean performClick() { super.performClick(); return true; }
}
